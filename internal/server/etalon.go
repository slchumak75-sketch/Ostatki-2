package server

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/slchumak75-sketch/Ostatki-2/internal/forecast"
	"github.com/slchumak75-sketch/Ostatki-2/internal/model"
	"github.com/slchumak75-sketch/Ostatki-2/internal/xlsx"
)

// Capture every warehouse/row, irrespective of filters or the virtual viewport.
// Old catalog rows survive clearing the workbook and loading a different base.
func (s *AppServer) catalogLocked() model.NomenclatureCatalog {
	if s.nomenclature == nil {
		s.nomenclature = map[string]model.NomenclatureRecord{}
	}
	if s.properties == nil {
		s.properties = map[string]bool{}
	}
	report := s.report
	for key, checked := range s.properties {
		r, ok := s.nomenclature[key]
		if !ok {
			var err error
			r, err = xlsx.RecordFromKey(key)
			if err != nil {
				continue
			}
		}
		r.Checked = checked
		r.MarkStock = s.markStocks[key]
		s.nomenclature[key] = r
	}
	if report != nil {
		for _, it := range report.Items {
			key := xlsx.NomenclaturePropertyKey(it.SKU, it.Group, it.Name, it.Warehouse)
			s.nomenclature[key] = model.NomenclatureRecord{Warehouse: it.Warehouse, SKU: it.SKU, Name: it.Name, Group: it.Group, Checked: s.properties[key], Rating: it.SalesSegment, Stock: it.ClosingStock, MarkStock: s.markStocks[key]}
		}
	}
	c := model.NomenclatureCatalog{Version: 2, Properties: map[string]bool{}, MarkStocks: map[string]float64{}, Nomenclature: map[string]model.NomenclatureRecord{}}
	for key, checked := range s.properties {
		c.Properties[key] = checked
	}
	for key, r := range s.nomenclature {
		c.Nomenclature[key] = r
		c.Properties[key] = r.Checked
	}
	for key, stock := range s.markStocks {
		if stock > 0 && c.Properties[key] {
			c.MarkStocks[key] = stock
		}
	}
	return c
}

func (s *AppServer) handleSaveEtalon(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, 405, "требуется POST")
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	dir, err := s.propertiesDirLocked()
	if err != nil {
		writeError(w, 500, err.Error())
		return
	}
	if err = s.loadPropertiesLocked(filepath.Join(dir, "properties.json")); err != nil {
		writeError(w, 500, err.Error())
		return
	}
	if r.URL.Path == "/api/etalon/save-confirmed" {
		var req struct {
			Token string `json:"token"`
		}
		if json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&req) != nil || req.Token != s.referenceTokenLocked() {
			writeError(w, 409, "Данные изменились. Подтвердите замену заново.")
			return
		}
	}
	if s.report == nil || len(s.report.Items) == 0 {
		writeError(w, 400, "Сначала загрузите ведомость 1С для сохранения текущего эталона")
		return
	}
	if err = s.persistPropertiesLocked(dir); err != nil {
		writeError(w, 500, err.Error())
		return
	}
	// Freeze only the currently loaded 1C base. Old checkbox-only records do
	// not have known ratings/stock and must not become fabricated zero ratings.
	catalog := model.NomenclatureCatalog{FileName: s.report.FileName, SavedAt: time.Now().Format(time.RFC3339), Version: 2, Properties: map[string]bool{}, Nomenclature: map[string]model.NomenclatureRecord{}}
	// Explicitly saving a new reference captures calculated ratings, never the
	// previous reference's frozen display overlay.
	catalog.Nomenclature = referenceRecords(s.report.Items, s.properties)
	for key, record := range catalog.Nomenclature {
		catalog.Properties[key] = record.Checked
	}

	raw, err := xlsx.GenerateNomenclatureXLSX(catalog.Nomenclature)
	if err != nil {
		writeError(w, 500, err.Error())
		return
	}
	if err = os.MkdirAll(dir, 0700); err != nil {
		writeError(w, 500, err.Error())
		return
	}
	name := etalonFileName(catalog.SavedAt)
	if err = writeVerifiedProperties(filepath.Join(dir, name), raw); err != nil {
		writeError(w, 500, "Эталон не сохранён: "+err.Error())
		return
	}
	// Батч-70: копия файла эталона — в папку из «Указать путь сохранения».
	if custom := s.etalonDirSetting(); custom != "" {
		if err = os.MkdirAll(custom, 0o700); err == nil {
			err = writeVerifiedProperties(filepath.Join(custom, name), raw)
		}
		if err != nil {
			writeError(w, 500, "Эталон не сохранён в указанную папку: "+err.Error())
			return
		}
	}
	if err = s.commitEtalonLocked(dir, catalog); err != nil {
		writeError(w, 500, "Эталон не активирован: "+err.Error())
		return
	}
	writeJSON(w, 200, map[string]any{"fileName": name, "directory": dir, "savedInProgram": true, "savedAt": s.etalonStoredAt, "state": s.buildStateEnvelopeLocked(), "etalonProperties": etalonProperties(s.etalon), "etalonLoaded": len(s.etalon) > 0})
}

// Only the two explicit reference actions call this function.
func (s *AppServer) commitEtalonLocked(dir string, catalog model.NomenclatureCatalog) error {
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	if catalog.SavedAt == "" {
		catalog.SavedAt = time.Now().Format(time.RFC3339)
	}
	catalog.StoredAt = time.Now().Format(time.RFC3339)
	raw, err := json.MarshalIndent(catalog, "", "  ")
	if err != nil {
		return err
	}
	if err := archiveReference(dir); err != nil {
		return err
	}
	path := filepath.Join(dir, "etalon.json")
	if old, err := os.ReadFile(path); err == nil {
		if err = writeVerifiedProperties(path+".bak", old); err != nil {
			return err
		}
	}
	if err = writeVerifiedProperties(path, raw); err != nil {
		return err
	}
	s.historyWorkbookID.Add(1)
	s.etalon = catalog.Nomenclature
	s.etalonSource = catalog.FileName
	trimReferenceHistory(dir)
	s.etalonSavedAt = catalog.SavedAt
	s.etalonStoredAt = catalog.StoredAt
	return nil
}

func (s *AppServer) handleImportEtalon(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, 405, "требуется POST")
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 65<<20)
	if err := r.ParseMultipartForm(8 << 20); err != nil {
		writeError(w, 400, "Не удалось принять эталон: допустимый размер файла — до 64 МБ")
		return
	}
	defer r.MultipartForm.RemoveAll()
	f, header, err := r.FormFile("file")
	if err != nil {
		writeError(w, 400, "выберите файл эталона")
		return
	}
	defer f.Close()
	raw, err := io.ReadAll(io.LimitReader(f, (64<<20)+1))
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	if len(raw) > 64<<20 {
		writeError(w, 413, "Эталон превышает допустимый размер файла 64 МБ")
		return
	}
	var catalog model.NomenclatureCatalog
	if strings.HasSuffix(strings.ToLower(header.Filename), ".json") {
		catalog, err = xlsx.DecodeNomenclatureCatalog(raw)
	} else {
		catalog.Version = 2
		catalog.Nomenclature, err = xlsx.ParseNomenclatureXLSX(raw)
		catalog.Properties = map[string]bool{}
		for key, v := range catalog.Nomenclature {
			catalog.Properties[key] = v.Checked
		}
		// В Excel-файле дата эталона не хранится — берём её из имени
		// «Эталон, ДД.ММ.ГГГГ.xlsx», иначе выгрузка теряла исходную дату.
		catalog.SavedAt = etalonDateFromFileName(header.Filename)
	}
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	if len(catalog.Nomenclature) == 0 {
		writeError(w, 400, "В эталоне нет номенклатуры с рейтингом")
		return
	}
	// Legacy five-column files contain no frozen rating: don't silently turn all ratings into zero.
	if !strings.HasSuffix(strings.ToLower(header.Filename), ".json") {
		if legacy, err := xlsx.IsLegacyPropertiesXLSX(raw); err != nil || legacy {
			writeError(w, 400, "Для эталона нужны шесть столбцов, включая Рейтинг и Остаток. Старый файл можно загрузить как свойства.")
			return
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	dir, err := s.propertiesDirLocked()
	if err != nil {
		writeError(w, 500, err.Error())
		return
	}
	if err = s.loadPropertiesLocked(filepath.Join(dir, "properties.json")); err != nil {
		writeError(w, 500, err.Error())
		return
	}
	if catalog.FileName == "" {
		catalog.FileName = header.Filename
	}
	if err = s.commitEtalonLocked(dir, catalog); err != nil {
		writeError(w, 500, fmt.Sprintf("Не удалось записать эталон: %v", err))
		return
	}
	for key, v := range catalog.Nomenclature {
		s.nomenclature[key] = v
		s.properties[key] = v.Checked
	}
	// An explicit import is durable, including the reference's checkmarks.
	if err = s.persistPropertiesLocked(dir); err != nil {
		writeError(w, 500, err.Error())
		return
	}
	if s.wb != nil {
		s.epoch.Add(1)
		s.report = forecast.CalculateExplicit(s.wb, s.params, s.overrides, s.orderExclusionsLocked(s.wb))
	}
	writeJSON(w, 200, map[string]any{"etalonProperties": etalonProperties(s.etalon), "etalonLoaded": len(s.etalon) > 0, "properties": s.properties, "nomenclature": s.catalogLocked().Nomenclature, "state": s.buildStateEnvelopeLocked(), "imported": len(catalog.Nomenclature), "fileName": etalonFileName(s.etalonSavedAt), "savedAt": s.etalonStoredAt})
}

// Export is read-only: even a download must not refresh the saved reference.
func (s *AppServer) handleExportEtalon(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodPost {
		writeError(w, 405, "требуется GET или POST")
		return
	}
	s.mu.Lock()
	dir, err := s.propertiesDirLocked()
	if err == nil {
		err = s.loadPropertiesLocked(filepath.Join(dir, "properties.json"))
	}
	name := etalonFileName(s.etalonSavedAt)
	records := map[string]model.NomenclatureRecord{}
	for k, v := range s.etalon {
		records[k] = v
	}
	s.mu.Unlock()
	if err != nil {
		writeError(w, 500, err.Error())
		return
	}
	if len(records) == 0 {
		writeError(w, 404, "Сначала сохраните или загрузите эталон")
		return
	}
	raw, err := xlsx.GenerateNomenclatureXLSX(records)
	if err != nil {
		writeError(w, 500, err.Error())
		return
	}
	if r.Method == http.MethodPost {
		s.saveExport(w, "Эталон", name, raw)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
	w.Header().Set("Content-Disposition", `attachment; filename="Etalon.xlsx"; filename*=UTF-8''`+url.PathEscape(name))
	_, _ = w.Write(raw)
}

// etalonDateFromFileName возвращает дату из имени «Эталон, ДД.ММ.ГГГГ.xlsx».
func etalonDateFromFileName(name string) string {
	base := strings.TrimSuffix(filepath.Base(name), filepath.Ext(name))
	base = strings.TrimSpace(strings.TrimPrefix(base, "Эталон,"))
	date, err := time.ParseInLocation("02.01.2006", strings.TrimSpace(base), time.Local)
	if err != nil {
		return ""
	}
	return date.Format(time.RFC3339)
}

// Keep the snapshot's original date on export, including after restart.
func etalonFileName(savedAt string) string {
	date, err := time.Parse(time.RFC3339, savedAt)
	if err != nil {
		date = time.Now()
	}
	return "Эталон, " + date.Format("02.01.2006") + ".xlsx"
}

// Reference marks are distinct from mutable working properties.
func etalonProperties(records map[string]model.NomenclatureRecord) map[string]bool {
	result := map[string]bool{}
	for key, record := range records {
		result[key] = record.Checked
	}
	return result
}

// Download the exact frozen snapshot, never the current working catalog.
func (s *AppServer) handleBackupEtalon(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodPost {
		writeError(w, 405, "требуется GET или POST")
		return
	}
	s.mu.Lock()
	dir, err := s.propertiesDirLocked()
	if err == nil {
		err = s.loadPropertiesLocked(filepath.Join(dir, "properties.json"))
	}
	if err != nil {
		s.mu.Unlock()
		writeError(w, 500, err.Error())
		return
	}
	if len(s.etalon) == 0 {
		s.mu.Unlock()
		writeError(w, 400, "Сначала загрузите эталон")
		return
	}
	catalog := model.NomenclatureCatalog{FileName: s.etalonSource, Version: 2, SavedAt: s.etalonSavedAt, StoredAt: s.etalonStoredAt, Properties: etalonProperties(s.etalon), Nomenclature: s.etalon}
	raw, err := json.MarshalIndent(catalog, "", "  ")
	name := strings.TrimSuffix(etalonFileName(s.etalonSavedAt), ".xlsx") + ", резервная копия.json"
	s.mu.Unlock()
	if err != nil {
		writeError(w, 500, err.Error())
		return
	}
	if r.Method == http.MethodPost {
		s.saveExport(w, "Эталон", name, raw)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Disposition", `attachment; filename="Etalon-backup.json"; filename*=UTF-8''`+url.PathEscape(name))
	_, _ = w.Write(raw)
}
