package server_test

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"mime"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/slchumak75-sketch/Ostatki-2/internal/model"
	"github.com/slchumak75-sketch/Ostatki-2/internal/server"
	"github.com/slchumak75-sketch/Ostatki-2/internal/xlsx"
)

func etalonRequest(t *testing.T, app *server.AppServer, method, path string, body any) *httptest.ResponseRecorder {
	t.Helper()
	raw, _ := json.Marshal(body)
	rec := httptest.NewRecorder()
	app.Handler().ServeHTTP(rec, httptest.NewRequest(method, path, bytes.NewReader(raw)))
	if rec.Code != 200 {
		t.Fatalf("%s: %d %s", path, rec.Code, rec.Body.String())
	}
	return rec
}
func etalonUpload(t *testing.T, app *server.AppServer, path, name string, raw []byte) *httptest.ResponseRecorder {
	t.Helper()
	var body bytes.Buffer
	mw := multipart.NewWriter(&body)
	f, _ := mw.CreateFormFile("file", name)
	_, _ = f.Write(raw)
	_ = mw.Close()
	req := httptest.NewRequest(http.MethodPost, path, &body)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	rec := httptest.NewRecorder()
	app.Handler().ServeHTTP(rec, req)
	return rec
}
func etalonReport(t *testing.T, app *server.AppServer) *model.CalculationReport {
	t.Helper()
	rec := etalonRequest(t, app, http.MethodGet, "/api/state", nil)
	var env struct {
		Report *model.CalculationReport `json:"report"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &env); err != nil {
		t.Fatal(err)
	}
	return env.Report
}

func TestStartupRecoversEtalonFromRepositoryJSONCopy(t *testing.T) {
	dir := t.TempDir()
	app := server.New(false)
	app.SetSaveDir(dir)
	key := xlsx.NomenclaturePropertyKey("SKU-JSON", "", "JSON item", "Warehouse")
	record := model.NomenclatureRecord{Warehouse: "Warehouse", SKU: "SKU-JSON", Name: "JSON item", Checked: true, Rating: 2, Stock: 4}
	catalog := model.NomenclatureCatalog{
		FileName:     "Эталон.json",
		SavedAt:      "2026-11-30T12:00:00Z",
		Version:      2,
		Properties:   map[string]bool{key: true},
		Nomenclature: map[string]model.NomenclatureRecord{key: record},
	}
	backupDir := filepath.Join(dir, "shared-etalon")
	if err := os.MkdirAll(backupDir, 0700); err != nil {
		t.Fatal(err)
	}
	raw, err := json.Marshal(catalog)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(backupDir, "etalon.json"), raw, 0600); err != nil {
		t.Fatal(err)
	}
	settings, err := json.Marshal(map[string]string{"etalonDir": backupDir})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "user-settings.json"), settings, 0600); err != nil {
		t.Fatal(err)
	}

	status := etalonRequest(t, app, http.MethodGet, "/api/properties", nil)
	var loaded struct {
		EtalonLoaded      bool            `json:"etalonLoaded"`
		EtalonProperties map[string]bool `json:"etalonProperties"`
	}
	if err := json.Unmarshal(status.Body.Bytes(), &loaded); err != nil {
		t.Fatal(err)
	}
	if !loaded.EtalonLoaded || !loaded.EtalonProperties[key] {
		t.Fatalf("repository JSON copy was not restored: %+v", loaded)
	}
	if _, err := os.Stat(filepath.Join(dir, "Свойства Номенклатуры", "etalon.json")); err != nil {
		t.Fatalf("recovered internal etalon catalog was not recreated: %v", err)
	}
}

func TestStartupRecoversEtalonFromSavedExcelCopy(t *testing.T) {
	for _, corruptCatalog := range []bool{false, true} {
		name := "missing catalog"
		if corruptCatalog {
			name = "corrupt catalog"
		}
		t.Run(name, func(t *testing.T) {
			dir := t.TempDir()
			app := server.New(false)
			app.SetSaveDir(dir)
			key := xlsx.NomenclaturePropertyKey("SKU-RECOVER", "", "Recovered item", "Warehouse")
			record := model.NomenclatureRecord{Warehouse: "Warehouse", SKU: "SKU-RECOVER", Name: "Recovered item", Checked: true, Rating: 3, Stock: 12}
			raw, err := xlsx.GenerateNomenclatureXLSX(map[string]model.NomenclatureRecord{key: record})
			if err != nil {
				t.Fatal(err)
			}
			backupDir := filepath.Join(dir, "Эталон")
			if err := os.MkdirAll(backupDir, 0700); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(filepath.Join(backupDir, "Эталон, 30.11.2026.xlsx"), raw, 0600); err != nil {
				t.Fatal(err)
			}
			catalogDir := filepath.Join(dir, "Свойства Номенклатуры")
			if corruptCatalog {
				if err := os.MkdirAll(catalogDir, 0700); err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(filepath.Join(catalogDir, "etalon.json"), []byte("{damaged"), 0600); err != nil {
					t.Fatal(err)
				}
			}

			status := etalonRequest(t, app, http.MethodGet, "/api/properties", nil)
			var loaded struct {
				EtalonLoaded      bool            `json:"etalonLoaded"`
				EtalonProperties map[string]bool `json:"etalonProperties"`
			}
			if err := json.Unmarshal(status.Body.Bytes(), &loaded); err != nil {
				t.Fatal(err)
			}
			if !loaded.EtalonLoaded || !loaded.EtalonProperties[key] {
				t.Fatalf("saved Excel copy was not restored: %+v", loaded)
			}
			if _, err := os.Stat(filepath.Join(catalogDir, "etalon.json")); err != nil {
				t.Fatalf("recovered internal etalon catalog was not recreated: %v", err)
			}
		})
	}
}

func TestEtalonManualOnlySnapshotAndLiveWorkbookRatings(t *testing.T) {
	dir := t.TempDir()
	app := server.New(false)
	app.SetSaveDir(dir)
	fixture := filepath.Join("..", "..", "Ведомость с периодом ОК (1).xlsx")
	if err := app.LoadWorkbookFromPath(fixture); err != nil {
		t.Fatal(err)
	}
	initial := etalonReport(t, app)
	target := initial.Items[0]
	key := xlsx.NomenclaturePropertyKey(target.SKU, target.Group, target.Name, target.Warehouse)
	storage := filepath.Join(dir, "Свойства Номенклатуры")
	etalonRequest(t, app, http.MethodPost, "/api/properties", map[string]bool{"save": true})
	if _, err := os.Stat(filepath.Join(storage, "etalon.json")); !os.IsNotExist(err) {
		t.Fatal("ordinary save created reference")
	}
	// A reference file may contain historical stock; it must not replace 1C stock.
	frozen := (target.SalesSegment + 1) % 6
	record := model.NomenclatureRecord{Warehouse: target.Warehouse, SKU: target.SKU, Name: target.Name, Group: target.Group, Checked: true, Rating: frozen, Stock: 999999}
	raw, err := xlsx.GenerateNomenclatureXLSX(map[string]model.NomenclatureRecord{key: record})
	if err != nil {
		t.Fatal(err)
	}
	rec := etalonUpload(t, app, "/api/etalon/import", "Эталон.xlsx", raw)
	if rec.Code != 200 {
		t.Fatal(rec.Code, rec.Body.String())
	}
	got := etalonReport(t, app).Items[0]
	if got.SalesSegment != target.SalesSegment || got.ClosingStock != target.ClosingStock {
		t.Fatal("reference rating/1C stock mismatch", got.SalesSegment, got.ClosingStock)
	}
	before, err := os.ReadFile(filepath.Join(storage, "etalon.json"))
	if err != nil {
		t.Fatal(err)
	}
	// Simulate a fresh 1C report with a changed closing balance.
	source, err := os.ReadFile(fixture)
	if err != nil {
		t.Fatal(err)
	}
	zr, err := zip.NewReader(bytes.NewReader(source), int64(len(source)))
	if err != nil {
		t.Fatal(err)
	}
	var changed bytes.Buffer
	zw := zip.NewWriter(&changed)
	patched := false
	newStock := target.ClosingStock + 123
	re := regexp.MustCompile(fmt.Sprintf(`(?s)<c\b[^>]*\br="G%d"[^>]*>.*?</c>`, target.ExcelRow))
	for _, f := range zr.File {
		r, _ := f.Open()
		data, _ := io.ReadAll(r)
		_ = r.Close()
		if strings.HasPrefix(f.Name, "xl/worksheets/") && re.Match(data) {
			data = re.ReplaceAll(data, []byte(fmt.Sprintf(`<c r="G%d"><v>%g</v></c>`, target.ExcelRow, newStock)))
			patched = true
		}
		w, _ := zw.Create(f.Name)
		_, _ = w.Write(data)
	}
	_ = zw.Close()
	if !patched {
		t.Fatal("fixture stock cell not found")
	}
	if err = app.LoadWorkbookFromBytes(changed.Bytes(), "Новая ведомость 1С.xlsx"); err != nil {
		t.Fatal(err)
	}
	got = etalonReport(t, app).Items[0]
	if got.SalesSegment != target.SalesSegment || got.ClosingStock != newStock {
		t.Fatalf("new 1C report: rating=%d stock=%v", got.SalesSegment, got.ClosingStock)
	}
	etalonRequest(t, app, http.MethodPost, "/api/params", initial.Params)
	etalonRequest(t, app, http.MethodPost, "/api/properties", map[string]bool{"save": true})
	after, _ := os.ReadFile(filepath.Join(storage, "etalon.json"))
	if !bytes.Equal(before, after) {
		t.Fatal("ordinary save/recalculation rewrote reference")
	}
	// Restart must retain live workbook ratings/stock and a separate fixed reference.
	restarted := server.New(false)
	restarted.SetSaveDir(dir)
	if err = restarted.LoadWorkbookFromBytes(changed.Bytes(), "Новая 1С.xlsx"); err != nil {
		t.Fatal(err)
	}
	got = etalonReport(t, restarted).Items[0]
	if got.SalesSegment != target.SalesSegment || got.ClosingStock != newStock {
		t.Fatal("restart lost reference or replaced stock")
	}
	// Stored stock is a constant too: reading/exporting the reference must
	// retain the imported balance, not the new live 1C balance.
	exported := etalonRequest(t, restarted, http.MethodGet, "/api/etalon/export", nil)
	stored, err := xlsx.ParseNomenclatureXLSX(exported.Body.Bytes())
	if err != nil {
		t.Fatal(err)
	}
	if r := stored[key]; r.Rating != frozen || r.Stock != 999999 {
		t.Fatal("stored reference stock/rating changed without manual save", r)
	}
	unchanged, _ := os.ReadFile(filepath.Join(storage, "etalon.json"))
	if !bytes.Equal(before, unchanged) {
		t.Fatal("restart/export rewrote the reference")
	}
	save := etalonRequest(t, restarted, http.MethodPost, "/api/etalon/save", nil)
	var ack struct {
		FileName       string `json:"fileName"`
		SavedInProgram bool   `json:"savedInProgram"`
	}
	_ = json.Unmarshal(save.Body.Bytes(), &ack)
	want := "Эталон, " + time.Now().Format("02.01.2006") + ".xlsx"
	if !ack.SavedInProgram {
		t.Fatal("server did not confirm saving in the program")
	}
	if ack.FileName != want {
		t.Fatal("reference must use date-only name", ack.FileName)
	}
	snapshot, err := os.ReadFile(filepath.Join(storage, want))
	if err != nil {
		t.Fatal(err)
	}
	records, err := xlsx.ParseNomenclatureXLSX(snapshot)
	if err != nil {
		t.Fatal(err)
	}
	if r := records[key]; r.Rating != target.SalesSegment || r.Stock != newStock || !r.Checked || r.Name != target.Name {
		t.Fatal("manual snapshot lost fields", r)
	}
	activeBefore, _ := os.ReadFile(filepath.Join(storage, "etalon.json"))
	shutdown := httptest.NewRecorder()
	restarted.Handler().ServeHTTP(shutdown, httptest.NewRequest(http.MethodPost, "/api/shutdown", nil))
	activeAfter, _ := os.ReadFile(filepath.Join(storage, "etalon.json"))
	if !bytes.Equal(activeBefore, activeAfter) {
		t.Fatal("exit rewrote the manual reference")
	}
}

func TestNomenclatureMetadataSurvivesClearRestartAndJSONImport(t *testing.T) {
	dir := t.TempDir()
	app := server.New(false)
	app.SetSaveDir(dir)
	key := xlsx.NomenclaturePropertyKey("00001", "", "Товар", "Склад А")
	record := model.NomenclatureRecord{Warehouse: "Склад А", SKU: "00001", Name: "Товар", Checked: false, Rating: 4, Stock: -1.25}
	catalog := model.NomenclatureCatalog{Version: 2, Properties: map[string]bool{key: false}, Nomenclature: map[string]model.NomenclatureRecord{key: record}}
	raw, _ := json.Marshal(catalog)
	rec := etalonUpload(t, app, "/api/properties/import", "backup.json", raw)
	if rec.Code != 200 {
		t.Fatal(rec.Body.String())
	}
	etalonRequest(t, app, http.MethodPost, "/api/properties", map[string]bool{"save": true})
	app.ClearDatabase()
	restarted := server.New(false)
	restarted.SetSaveDir(dir)
	rec = etalonRequest(t, restarted, http.MethodGet, "/api/properties/export", nil)
	rows, err := xlsx.ParseNomenclatureXLSX(rec.Body.Bytes())
	if err != nil || rows[key] != record {
		t.Fatal("six fields lost after clear/restart", rows, err)
	}
	// A corrupt import is rejected before mutating the catalog.
	bad := etalonUpload(t, restarted, "/api/etalon/import", "bad.xlsx", []byte("broken"))
	if bad.Code != 400 {
		t.Fatal("broken reference accepted")
	}
	rec = etalonRequest(t, restarted, http.MethodGet, "/api/properties/export", nil)
	rows, err = xlsx.ParseNomenclatureXLSX(rec.Body.Bytes())
	if err != nil || rows[key] != record {
		t.Fatal("bad import changed catalog")
	}
}

func TestVariant5MigratesVariant4PropertiesReadOnly(t *testing.T) {
	// On Unix os.UserConfigDir follows XDG_CONFIG_HOME; Windows defaults are separately packaged.
	root := t.TempDir()
	t.Setenv("XDG_CONFIG_HOME", root)
	t.Setenv("APPDATA", root)
	t.Setenv("HOME", root)
	config, err := os.UserConfigDir()
	if err != nil {
		t.Fatal(err)
	}
	root = config
	dir := filepath.Join(root, "Ostatki2", "properties")
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	key := xlsx.NomenclaturePropertyKey("001", "", "", "Склад")
	old, _ := json.Marshal(map[string]bool{key: true})
	path := filepath.Join(dir, "properties.json")
	if err := os.WriteFile(path, old, 0600); err != nil {
		t.Fatal(err)
	}
	app := server.New(false)
	rec := etalonRequest(t, app, http.MethodGet, "/api/properties", nil)
	var ack struct {
		Properties map[string]bool `json:"properties"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &ack)
	if !ack.Properties[key] {
		t.Fatal("old marks not migrated")
	}
	etalonRequest(t, app, http.MethodPost, "/api/properties", map[string]bool{"save": true})
	after, _ := os.ReadFile(path)
	if !bytes.Equal(old, after) {
		t.Fatal("Variant 4 catalog was changed")
	}
	if _, err := os.Stat(filepath.Join(root, "Ostatki2", "properties-v5", "properties.json")); err != nil {
		t.Fatal(err)
	}
}

func TestEtalonStoredDatePreservedOnExport(t *testing.T) {
	dir := t.TempDir()
	app := server.New(false)
	app.SetSaveDir(dir)
	r := model.NomenclatureRecord{Warehouse: "Склад А", SKU: "001", Name: "Товар", Rating: 4, Stock: 12.5}
	key := xlsx.NomenclaturePropertyKey(r.SKU, r.Group, r.Name, r.Warehouse)
	c := model.NomenclatureCatalog{Version: 2, SavedAt: "2026-10-20T14:15:00+03:00", Properties: map[string]bool{key: false}, Nomenclature: map[string]model.NomenclatureRecord{key: r}}
	raw, _ := json.Marshal(c)
	rec := etalonUpload(t, app, "/api/etalon/import", "Эталон.json", raw)
	if rec.Code != 200 {
		t.Fatal(rec.Body.String())
	}
	restarted := server.New(false)
	restarted.SetSaveDir(dir)
	info := etalonRequest(t, restarted, http.MethodGet, "/api/properties", nil)
	var result struct {
		FileName string `json:"etalonFileName"`
	}
	_ = json.Unmarshal(info.Body.Bytes(), &result)
	if result.FileName != "Эталон, 20.10.2026.xlsx" {
		t.Fatal("snapshot date lost", result.FileName)
	}
	exported := etalonRequest(t, restarted, http.MethodGet, "/api/etalon/export", nil)
	disposition, params, err := mime.ParseMediaType(exported.Header().Get("Content-Disposition"))
	if err != nil || disposition != "attachment" || params["filename"] != result.FileName {
		t.Fatal("export filename mismatch", params, err)
	}
	records, err := xlsx.ParseNomenclatureXLSX(exported.Body.Bytes())
	if err != nil || records[key] != r {
		t.Fatal("export changed saved stock/rating", records, err)
	}
}

func TestSaveStatusesSurviveRestart(t *testing.T) {
	dir := t.TempDir()
	app := server.New(false)
	app.SetSaveDir(dir)
	rec := etalonRequest(t, app, http.MethodPost, "/api/properties", map[string]bool{"save": true})
	var saved struct {
		FileName string `json:"fileName"`
		SavedAt  string `json:"savedAt"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &saved); err != nil {
		t.Fatal(err)
	}
	if _, err := time.Parse(time.RFC3339, saved.SavedAt); err != nil {
		t.Fatal("no durable save timestamp", err)
	}
	r := model.NomenclatureRecord{SKU: "001", Name: "Товар", Warehouse: "Склад", Stock: 10, Rating: 1}
	key := xlsx.NomenclaturePropertyKey(r.SKU, r.Group, r.Name, r.Warehouse)
	catalog := model.NomenclatureCatalog{Version: 2, SavedAt: "2026-10-20T12:13:14+03:00", Properties: map[string]bool{key: false}, Nomenclature: map[string]model.NomenclatureRecord{key: r}}
	raw, _ := json.Marshal(catalog)
	uploaded := etalonUpload(t, app, "/api/etalon/import", "Эталон.json", raw)
	if uploaded.Code != 200 {
		t.Fatal(uploaded.Body.String())
	}
	var imported struct {
		SavedAt string `json:"savedAt"`
	}
	_ = json.Unmarshal(uploaded.Body.Bytes(), &imported)
	if _, err := time.Parse(time.RFC3339, imported.SavedAt); err != nil {
		t.Fatal("missing import save timestamp")
	}
	restarted := server.New(false)
	restarted.SetSaveDir(dir)
	rec = etalonRequest(t, restarted, http.MethodGet, "/api/properties", nil)
	var status struct {
		LastFileName   string `json:"lastFileName"`
		SavedAt        string `json:"savedAt"`
		EtalonFileName string `json:"etalonFileName"`
		EtalonSavedAt  string `json:"etalonSavedAt"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &status)
	if status.EtalonFileName != "Эталон, 20.10.2026.xlsx" || status.EtalonSavedAt != imported.SavedAt {
		t.Fatal("reference source date and in-program save time were not retained", status)
	}
	if status.LastFileName != "properties.json" || status.SavedAt == "" {
		t.Fatal("catalog save metadata was not retained", status)
	}
	// A new manual snapshot's own filename/time must be restored exactly as well.
	rec = etalonRequest(t, restarted, http.MethodPost, "/api/properties", map[string]bool{"save": true})
	_ = json.Unmarshal(rec.Body.Bytes(), &saved)
	again := server.New(false)
	again.SetSaveDir(dir)
	rec = etalonRequest(t, again, http.MethodGet, "/api/properties", nil)
	_ = json.Unmarshal(rec.Body.Bytes(), &status)
	if status.LastFileName != saved.FileName || status.SavedAt != saved.SavedAt {
		t.Fatal("manual snapshot status changed after restart", status, saved)
	}
}

func TestSameWorkbookReferenceAfterClear(t *testing.T) {
	app := server.New(false)
	app.SetSaveDir(t.TempDir())
	raw, err := os.ReadFile(filepath.Join("..", "..", "Ведомость с периодом ОК (1).xlsx"))
	if err != nil {
		t.Fatal(err)
	}
	if err = app.LoadWorkbookFromBytes(raw, "same.xlsx"); err != nil {
		t.Fatal(err)
	}
	// Mark the full report so both stock and rating comparison branches are tested.
	props := map[string]bool{}
	for _, it := range etalonReport(t, app).Items {
		props[xlsx.NomenclaturePropertyKey(it.SKU, it.Group, it.Name, it.Warehouse)] = true
	}
	etalonRequest(t, app, http.MethodPost, "/api/properties", map[string]any{"properties": props})
	// Seed an older reference with stale ratings. Saving a new reference must
	// replace these with the current calculation, not re-freeze the old overlay.
	old := map[string]model.NomenclatureRecord{}
	for _, it := range etalonReport(t, app).Items {
		key := xlsx.NomenclaturePropertyKey(it.SKU, it.Group, it.Name, it.Warehouse)
		old[key] = model.NomenclatureRecord{SKU: it.SKU, Name: it.Name, Group: it.Group, Warehouse: it.Warehouse, Checked: true, Rating: 1, Stock: 0}
	}
	oldRaw, err := xlsx.GenerateNomenclatureXLSX(old)
	if err != nil {
		t.Fatal(err)
	}
	if rec := etalonUpload(t, app, "/api/etalon/import", "old.xlsx", oldRaw); rec.Code != 200 {
		t.Fatal(rec.Body.String())
	}
	etalonRequest(t, app, http.MethodPost, "/api/etalon/save", nil)
	app.ClearDatabase()
	if err = app.LoadWorkbookFromBytes(raw, "same.xlsx"); err != nil {
		t.Fatal(err)
	}
	assertSameWorkbookComparison(t, app)
	// JSON persistence and the six-column XLSX export/import must both retain
	// distinct duplicate rows without relying on the original workbook path.
	restarted := server.New(false)
	restarted.SetSaveDir(app.SaveDir())
	if err = restarted.LoadWorkbookFromBytes(raw, "same.xlsx"); err != nil {
		t.Fatal(err)
	}
	assertSameWorkbookComparison(t, restarted)
	exported := etalonRequest(t, restarted, http.MethodGet, "/api/etalon/export", nil)
	imported := server.New(false)
	imported.SetSaveDir(t.TempDir())
	if rec := etalonUpload(t, imported, "/api/etalon/import", "reference.xlsx", exported.Body.Bytes()); rec.Code != 200 {
		t.Fatal(rec.Body.String())
	}
	if err = imported.LoadWorkbookFromBytes(raw, "same.xlsx"); err != nil {
		t.Fatal(err)
	}
	assertSameWorkbookComparison(t, imported)
}

func assertSameWorkbookComparison(t *testing.T, app *server.AppServer) {
	t.Helper()
	rec := etalonRequest(t, app, http.MethodGet, "/api/etalon/compare", nil)
	var result struct {
		Count int `json:"matchedCount"`
		Rows  []struct {
			ExcelRow      int     `json:"excelRow"`
			Matches       bool    `json:"matches"`
			EtalonStock   float64 `json:"etalonStock"`
			EtalonRating  int     `json:"etalonRating"`
			CurrentRating int     `json:"currentRating"`
		} `json:"rows"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &result); err != nil {
		t.Fatal(err)
	}
	if len(result.Rows) != len(etalonReport(t, app).Items) {
		t.Fatal("comparison skipped workbook rows")
	}
	for _, row := range result.Rows {
		if row.EtalonRating != row.CurrentRating {
			t.Fatalf("same workbook changed rating at row %d: %d -> %d", row.ExcelRow, row.EtalonRating, row.CurrentRating)
		}
	}
	if result.Count != 0 {
		for _, r := range result.Rows {
			if r.Matches {
				t.Logf("false difference: %+v", r)
			}
		}
		t.Fatalf("identical workbook has %d differences", result.Count)
	}
}

// Репозиторные файлы эталона — тот самый случай пользователя: настоящий
// etalon.json (33 213 позиций) и «Эталон, 30.11.2026.xlsx» с 33 214 строками.
func repositoryEtalonFiles(t *testing.T) (jsonPath, excelPath string, jsonRaw, excelRaw []byte) {
	t.Helper()
	root := filepath.Join("..", "..")
	jsonPath = filepath.Join(root, "etalon.json")
	excelPath = filepath.Join(root, "Эталон, 30.11.2026.xlsx")
	var err error
	if jsonRaw, err = os.ReadFile(jsonPath); err != nil {
		t.Fatalf("нет репозиторного etalon.json: %v", err)
	}
	if excelRaw, err = os.ReadFile(excelPath); err != nil {
		t.Fatalf("нет репозиторного «Эталон, 30.11.2026.xlsx»: %v", err)
	}
	return jsonPath, excelPath, jsonRaw, excelRaw
}

func assertRepositoryEtalonImported(t *testing.T, rec *httptest.ResponseRecorder, want int) map[string]any {
	t.Helper()
	if rec.Code != 200 {
		t.Fatalf("импорт эталона: %d %s", rec.Code, rec.Body.String())
	}
	var result map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &result); err != nil {
		t.Fatal(err)
	}
	if loaded, _ := result["etalonLoaded"].(bool); !loaded {
		t.Fatal("эталон не отмечен загруженным")
	}
	if got, _ := result["imported"].(float64); int(got) != want {
		t.Fatalf("импортировано %v позиций, ожидалось %d", result["imported"], want)
	}
	return result
}

func TestRepositoryEtalonJSONImports(t *testing.T) {
	_, _, jsonRaw, _ := repositoryEtalonFiles(t)
	dir := t.TempDir()
	app := server.New(false)
	app.SetSaveDir(dir)
	assertRepositoryEtalonImported(t, etalonUpload(t, app, "/api/etalon/import", "etalon.json", jsonRaw), 33213)
	if _, err := os.Stat(filepath.Join(dir, "Свойства Номенклатуры", "etalon.json")); err != nil {
		t.Fatalf("импортированный эталон не записан: %v", err)
	}
}

func TestRepositoryEtalonExcelImports(t *testing.T) {
	_, _, _, excelRaw := repositoryEtalonFiles(t)
	dir := t.TempDir()
	app := server.New(false)
	app.SetSaveDir(dir)
	result := assertRepositoryEtalonImported(t, etalonUpload(t, app, "/api/etalon/import", "Эталон, 30.11.2026.xlsx", excelRaw), 33213)
	// Дата эталона из имени файла должна сохраниться: от неё зависит имя выгрузки.
	if got := fmt.Sprint(result["fileName"]); got != "Эталон, 30.11.2026.xlsx" {
		t.Fatalf("дата эталона потеряна после импорта Excel: %q", got)
	}
}

// Регрессия: пятиколоночная копия «Эталон, ДД.ММ.ГГГГ.xlsx» в папке загрузок
// обрывала запуск и КАЖДЫЙ импорт — восстановление возвращало ошибку чтения
// старой копии, хотя пригодный файл лежал рядом.
func TestLegacyEtalonCopyDoesNotBlockStartupOrImport(t *testing.T) {
	_, _, jsonRaw, _ := repositoryEtalonFiles(t)
	dir := t.TempDir()
	app := server.New(false)
	app.SetSaveDir(dir)
	backupDir := filepath.Join(dir, "Эталон")
	if err := os.MkdirAll(backupDir, 0700); err != nil {
		t.Fatal(err)
	}
	legacyRaw := legacyPropertiesXLSX(t)
	if err := os.WriteFile(filepath.Join(backupDir, "Эталон, 31.12.2026.xlsx"), legacyRaw, 0600); err != nil {
		t.Fatal(err)
	}

	status := etalonRequest(t, app, http.MethodGet, "/api/properties", nil)
	var loaded struct {
		EtalonLoaded bool `json:"etalonLoaded"`
	}
	if err := json.Unmarshal(status.Body.Bytes(), &loaded); err != nil {
		t.Fatal(err)
	}
	if loaded.EtalonLoaded {
		t.Fatal("пятиколоночная копия не должна считаться эталоном")
	}
	assertRepositoryEtalonImported(t, etalonUpload(t, app, "/api/etalon/import", "etalon.json", jsonRaw), 33213)
}

// Регрессия: повреждённый внутренний etalon.json (например, обрезанная копия)
// возвращал 500 на /api/properties и на импорт пригодного файла. Теперь это
// состояние «эталон не загружен», а импорт работает и заменяет файл.
func TestDamagedInternalEtalonDoesNotBlockImport(t *testing.T) {
	_, _, jsonRaw, _ := repositoryEtalonFiles(t)
	dir := t.TempDir()
	catalogDir := filepath.Join(dir, "Свойства Номенклатуры")
	if err := os.MkdirAll(catalogDir, 0700); err != nil {
		t.Fatal(err)
	}
	damaged := jsonRaw[:len(jsonRaw)/2]
	if err := os.WriteFile(filepath.Join(catalogDir, "etalon.json"), damaged, 0600); err != nil {
		t.Fatal(err)
	}
	app := server.New(false)
	app.SetSaveDir(dir)

	status := etalonRequest(t, app, http.MethodGet, "/api/properties", nil)
	var loaded struct {
		EtalonLoaded bool `json:"etalonLoaded"`
	}
	if err := json.Unmarshal(status.Body.Bytes(), &loaded); err != nil {
		t.Fatal(err)
	}
	if loaded.EtalonLoaded {
		t.Fatal("повреждённый эталон не должен считаться загруженным")
	}
	assertRepositoryEtalonImported(t, etalonUpload(t, app, "/api/etalon/import", "etalon.json", jsonRaw), 33213)
	restored, err := os.ReadFile(filepath.Join(catalogDir, "etalon.json"))
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Equal(restored, damaged) {
		t.Fatal("повреждённый etalon.json не заменён импортированным")
	}
}

// legacyPropertiesXLSX собирает старый пятиколоночный файл
// (Склад | Артикул | Группа | Номенклатура | +) — как эталоны до Варианта 5.
func legacyPropertiesXLSX(t *testing.T) []byte {
	t.Helper()
	cell := func(ref, text string) string {
		return `<c r="` + ref + `" t="inlineStr"><is><t xml:space="preserve">` + text + `</t></is></c>`
	}
	head := []string{"Склад", "Артикул", "Группа", "Номенклатура", "+"}
	row1 := `<row r="1">`
	row2 := `<row r="2">`
	for i, h := range head {
		col := xlsx.ColIndexToLetters(i + 1)
		row1 += cell(col+"1", h)
		row2 += cell(col+"2", []string{"Склад", "LEGACY-1", "Группа", "Старый товар", "1"}[i])
	}
	row1 += `</row>`
	row2 += `</row>`
	parts := map[string]string{
		"[Content_Types].xml": `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`,
		"_rels/.rels":        `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
		"xl/workbook.xml":    `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Номенклатура" sheetId="1" r:id="rId1"/></sheets></workbook>`,
		"xl/_rels/workbook.xml.rels": `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
		"xl/worksheets/sheet1.xml": `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>` + row1 + row2 + `</sheetData></worksheet>`,
	}
	var out bytes.Buffer
	zw := zip.NewWriter(&out)
	for name, data := range parts {
		w, err := zw.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err = w.Write([]byte(data)); err != nil {
			t.Fatal(err)
		}
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	return out.Bytes()
}

// Регрессия: повреждённый properties.json (обрезанная запись) блокировал
// загрузку — и /api/properties, и импорт эталона возвращали 500.
func TestDamagedPropertiesFileDoesNotBlockEtalonImport(t *testing.T) {
	_, _, jsonRaw, _ := repositoryEtalonFiles(t)
	dir := t.TempDir()
	catalogDir := filepath.Join(dir, "Свойства Номенклатуры")
	if err := os.MkdirAll(catalogDir, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(catalogDir, "properties.json"), []byte(`{"version":2,"properti`), 0600); err != nil {
		t.Fatal(err)
	}
	app := server.New(false)
	app.SetSaveDir(dir)
	etalonRequest(t, app, http.MethodGet, "/api/properties", nil)
	assertRepositoryEtalonImported(t, etalonUpload(t, app, "/api/etalon/import", "etalon.json", jsonRaw), 33213)
}
