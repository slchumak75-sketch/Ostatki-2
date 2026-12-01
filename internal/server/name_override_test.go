package server

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/slchumak75-sketch/Ostatki-2/internal/xlsx"
)

func TestNameOverridePersistsInWorkbookAndHistory(t *testing.T) {
	t.Setenv("APPDATA", t.TempDir())
	t.Setenv("XDG_CONFIG_HOME", t.TempDir())
	saveDir := t.TempDir()
	app := New(false)
	app.SetSaveDir(saveDir)
	repoFile := filepath.Join("..", "..", "Ведомость с периодом ОК (1).xlsx")
	if err := app.LoadWorkbookFromPath(repoFile); err != nil { t.Fatal(err) }
	h := app.Handler()
	if len(app.wb.Items) == 0 { t.Fatal("fixture must have workbook items") }
	targetIndex := len(app.wb.Items) / 2
	row := app.wb.Items[targetIndex].ExcelRow
	original := app.wb.Items[targetIndex].Name
	originalNames := make(map[int]string, len(app.wb.Items))
	for _, item := range app.wb.Items { originalNames[item.ExcelRow] = item.Name }

	getHistory := func() actionHistorySnapshot {
		t.Helper()
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/action-history", nil))
		if rec.Code != http.StatusOK { t.Fatalf("history GET: %d %s", rec.Code, rec.Body.String()) }
		var snap actionHistorySnapshot
		if err := json.Unmarshal(rec.Body.Bytes(), &snap); err != nil { t.Fatal(err) }
		return snap
	}
	applyName := func(value string) stateEnvelope {
		t.Helper()
		body, _ := json.Marshal(nameOverrideRequest{ExcelRow: row, Name: value})
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/api/name-override", bytes.NewReader(body)))
		if rec.Code != http.StatusOK { t.Fatalf("name-override: %d %s", rec.Code, rec.Body.String()) }
		var env stateEnvelope
		if err := json.Unmarshal(rec.Body.Bytes(), &env); err != nil { t.Fatal(err) }
		return env
	}
	before := getHistory()
	changed := `Новый & <товар> "тест"`
	env := applyName(changed)
	if app.nameOverrides[row] != changed || app.nameOriginals[row] != original { t.Fatalf("unexpected override tracking: %#v %#v", app.nameOverrides, app.nameOriginals) }
	if env.NameOverrides[row] != changed { t.Fatalf("state envelope does not contain edited name: %#v", env.NameOverrides) }
	for _, item := range app.wb.Items {
		if item.ExcelRow != row && item.Name != originalNames[item.ExcelRow] {
			t.Fatalf("editing Excel row %d changed workbook row %d: got %q want %q", row, item.ExcelRow, item.Name, originalNames[item.ExcelRow])
		}
	}
	for _, item := range app.report.Items {
		if item.ExcelRow != row && item.Name != originalNames[item.ExcelRow] {
			t.Fatalf("editing Excel row %d changed report row %d: got %q want %q", row, item.ExcelRow, item.Name, originalNames[item.ExcelRow])
		}
	}
	parsed, err := xlsx.ParseBytes(app.rawXLSX, "edited.xlsx")
	if err != nil { t.Fatalf("edited XLSX does not parse: %v", err) }
	idx := findWorkbookItemIndex(parsed, row)
	if idx < 0 || parsed.Items[idx].Name != changed { t.Fatalf("XLSX name did not persist: row=%d", row) }
	after := getHistory()

	for _, tc := range []struct { name string; snap actionHistorySnapshot; want string }{
		{name: "undo", snap: before, want: original},
		{name: "redo", snap: after, want: changed},
	} {
		t.Run(tc.name, func(t *testing.T) {
			body, _ := json.Marshal(tc.snap)
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/api/action-history", bytes.NewReader(body)))
			if rec.Code != http.StatusOK { t.Fatalf("history restore: %d %s", rec.Code, rec.Body.String()) }
			if idx := findWorkbookItemIndex(app.wb, row); idx < 0 || app.wb.Items[idx].Name != tc.want { t.Fatalf("restored workbook name mismatch: got row index %d", idx) }
			parsed, err := xlsx.ParseBytes(app.rawXLSX, "history.xlsx")
			if err != nil { t.Fatalf("restored XLSX does not parse: %v", err) }
			if idx := findWorkbookItemIndex(parsed, row); idx < 0 || parsed.Items[idx].Name != tc.want { t.Fatalf("restored XLSX name mismatch: row index %d", idx) }
		})
	}

	app.mu.Lock()
	result, err := app.saveDatabaseCoreLocked()
	app.mu.Unlock()
	if err != nil { t.Fatalf("save database: %v", err) }
	saved, err := os.ReadFile(result.FilePath)
	if err != nil { t.Fatalf("read saved database: %v", err) }
	restored := New(false)
	restored.SetSaveDir(t.TempDir())
	if err := restored.restoreSavedDatabaseBytes(saved, result.FileName, result.FilePath); err != nil { t.Fatalf("restore saved database: %v", err) }
	if idx := findWorkbookItemIndex(restored.wb, row); idx < 0 || restored.wb.Items[idx].Name != changed { t.Fatalf("saved database lost edited name at row %d", row) }
	parsed, err = xlsx.ParseBytes(restored.rawXLSX, result.FileName)
	if err != nil { t.Fatalf("restored saved XLSX is invalid: %v", err) }
	if idx := findWorkbookItemIndex(parsed, row); idx < 0 || parsed.Items[idx].Name != changed { t.Fatalf("restored XLSX lost edited name at row %d", row) }
	restored.mu.Lock()
	restored.wb.FilePath = result.FilePath
	restored.mu.Unlock()
	changedAgain := changed + " сохраняемо"
	body, _ := json.Marshal(nameOverrideRequest{ExcelRow: row, Name: changedAgain})
	rec := httptest.NewRecorder()
	restored.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/api/name-override", bytes.NewReader(body)))
	if rec.Code != http.StatusOK { t.Fatalf("edit restored database: %d %s", rec.Code, rec.Body.String()) }
	rec = httptest.NewRecorder()
	restored.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/api/save-inplace", nil))
	if rec.Code != http.StatusOK { t.Fatalf("save restored database in place: %d %s", rec.Code, rec.Body.String()) }
	savedAgain, err := os.ReadFile(result.FilePath)
	if err != nil { t.Fatalf("read in-place saved database: %v", err) }
	reopened := New(false)
	if err := reopened.restoreSavedDatabaseBytes(savedAgain, result.FileName, result.FilePath); err != nil { t.Fatalf("reopen in-place database: %v", err) }
	if idx := findWorkbookItemIndex(reopened.wb, row); idx < 0 || reopened.wb.Items[idx].Name != changedAgain { t.Fatalf("in-place save lost later nomenclature edit at row %d", row) }
}
