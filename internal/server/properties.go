package server

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/slchumak75-sketch/Ostatki-2/internal/forecast"
	"github.com/slchumak75-sketch/Ostatki-2/internal/model"
	"github.com/slchumak75-sketch/Ostatki-2/internal/xlsx"
)

// Свойства не зависят от текущей ведомости и не очищаются вместе с базой.
// В памяти хранятся также false, чтобы снятая отметка не восстановилась из старой базы.
func (s *AppServer) propertiesDirLocked() (string, error) {
	if s.customSaveDir != "" {
		return filepath.Join(s.customSaveDir, "Свойства Номенклатуры"), nil
	}
	dir, err := os.UserConfigDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, "Ostatki2", "properties-v5"), nil
}
type etalonRecoveryFile struct {
	path    string
	date    time.Time
	modTime time.Time
}

// recoverEtalonLocked restores the app's frozen catalog from an adjacent
// etalon.json or saved Excel copy. It only searches known app/reference folders
// and only runs when the internal etalon.json is missing, unreadable, or empty.
func (s *AppServer) recoverEtalonLocked(propertiesDir string) (bool, error) {
	dirs := []string{propertiesDir}
	if custom := s.etalonDirSetting(); custom != "" {
		dirs = append(dirs, custom)
	}
	if output, err := s.outputDirLocked("Эталон"); err == nil {
		dirs = append(dirs, output)
	}
	if workingDir, err := os.Getwd(); err == nil {
		dirs = append(dirs, workingDir)
	}
	if executable, err := os.Executable(); err == nil {
		dirs = append(dirs, filepath.Dir(executable))
	}
	seenDirs := make(map[string]bool, len(dirs))
	searchDirs := make([]string, 0, len(dirs))
	for _, dir := range dirs {
		dir = filepath.Clean(dir)
		if dir == "." || seenDirs[dir] {
			continue
		}
		seenDirs[dir] = true
		searchDirs = append(searchDirs, dir)
	}
	internalJSONPath, _ := filepath.Abs(filepath.Join(propertiesDir, "etalon.json"))
	var lastErr error
	// Проблемы найденных, но непригодных копий не должны отменять уже успешную
	// загрузку или импорт: битый старый файл в папке загрузок блокировал запуск.
	var problems []string
	rememberProblem := func(err error) {
		lastErr = err
		problems = append(problems, err.Error())
	}
	for _, dir := range searchDirs {
		candidatePath := filepath.Join(dir, "etalon.json")
		absolutePath, _ := filepath.Abs(candidatePath)
		if absolutePath == internalJSONPath {
			continue
		}
		raw, err := os.ReadFile(candidatePath)
		if os.IsNotExist(err) {
			continue
		}
		if err != nil {
			rememberProblem(err)
			continue
		}
		catalog, err := xlsx.DecodeNomenclatureCatalog(raw)
		if err != nil {
			rememberProblem(fmt.Errorf("%s: %w", candidatePath, err))
			continue
		}
		if len(catalog.Nomenclature) == 0 {
			rememberProblem(fmt.Errorf("%s: каталог эталона пуст", candidatePath))
			continue
		}
		if catalog.FileName == "" {
			catalog.FileName = filepath.Base(candidatePath)
		}
		if catalog.SavedAt == "" {
			if info, err := os.Stat(candidatePath); err == nil {
				catalog.SavedAt = info.ModTime().Format(time.RFC3339)
			}
		}
		if err := s.commitEtalonLocked(propertiesDir, catalog); err != nil {
			return false, err
		}
		return true, nil
	}
	files := make([]etalonRecoveryFile, 0)
	for _, dir := range searchDirs {
		entries, err := os.ReadDir(dir)
		if err != nil {
			continue
		}
		for _, entry := range entries {
			name := entry.Name()
			if entry.IsDir() || !strings.HasPrefix(name, "Эталон, ") || !strings.EqualFold(filepath.Ext(name), ".xlsx") {
				continue
			}
			info, err := entry.Info()
			if err != nil || !info.Mode().IsRegular() {
				continue
			}
			dateText := strings.TrimSuffix(strings.TrimPrefix(name, "Эталон, "), filepath.Ext(name))
			date, err := time.ParseInLocation("02.01.2006", dateText, time.Local)
			if err != nil {
				date = info.ModTime()
			}
			files = append(files, etalonRecoveryFile{path: filepath.Join(dir, name), date: date, modTime: info.ModTime()})
		}
	}
	if len(files) == 0 {
		if lastErr != nil {
			return false, fmt.Errorf("не удалось восстановить эталон из сохранённых файлов: %w", lastErr)
		}
		return false, nil
	}
	sort.Slice(files, func(i, j int) bool {
		if files[i].date.Equal(files[j].date) {
			return files[i].modTime.After(files[j].modTime)
		}
		return files[i].date.After(files[j].date)
	})
	for _, candidate := range files {
		raw, err := os.ReadFile(candidate.path)
		if err != nil {
			rememberProblem(err)
			continue
		}
		legacy, err := xlsx.IsLegacyPropertiesXLSX(raw)
		if err != nil {
			rememberProblem(fmt.Errorf("%s: %w", filepath.Base(candidate.path), err))
			continue
		}
		if legacy {
			// Пятиколоночная копия эталоном не является; её пропуск не должен
			// выглядеть как ошибка восстановления.
			continue
		}
		records, err := xlsx.ParseNomenclatureXLSX(raw)
		if err != nil {
			rememberProblem(fmt.Errorf("%s: %w", filepath.Base(candidate.path), err))
			continue
		}
		if len(records) == 0 {
			rememberProblem(fmt.Errorf("%s: в эталоне нет номенклатуры", filepath.Base(candidate.path)))
			continue
		}
		catalog := model.NomenclatureCatalog{
			FileName:     filepath.Base(candidate.path),
			SavedAt:      candidate.date.Format(time.RFC3339),
			Version:      2,
			Properties:   make(map[string]bool, len(records)),
			Nomenclature: records,
		}
		for key, record := range records {
			catalog.Properties[key] = record.Checked
		}
		if err := s.commitEtalonLocked(propertiesDir, catalog); err != nil {
			return false, err
		}
		return true, nil
	}
	if len(problems) == 0 {
		// Совсем нет пригодных копий — это не ошибка, а обычное состояние
		// первого запуска: интерфейс покажет «Эталон не загружен».
		return false, nil
	}
	return false, fmt.Errorf("не удалось восстановить эталон из сохранённых файлов: %s", strings.Join(problems, "; "))
}

func (s *AppServer) loadPropertiesLocked(latest string) error {
	if !s.propertiesLoaded {
		s.properties = make(map[string]bool)
		s.markStocks = make(map[string]float64)
		s.nomenclature = map[string]model.NomenclatureRecord{}
		s.etalon = map[string]model.NomenclatureRecord{}
		s.etalonSavedAt = ""
		s.etalonStoredAt = ""
		s.propertiesSavedAt = ""
		s.propertiesFileName = ""
		loadedPath := latest
		raw, err := os.ReadFile(latest)
		if os.IsNotExist(err) && s.customSaveDir == "" {
			// Read-only migration: never rewrite Variant 4's catalog.
			loadedPath = filepath.Join(filepath.Dir(filepath.Dir(latest)), "properties", "properties.json")
			raw, err = os.ReadFile(loadedPath)
		}
		if err != nil && !os.IsNotExist(err) {
			return fmt.Errorf("не удалось прочитать свойства: %w", err)
		}
		if err == nil {
			// Повреждённый файл рабочих свойств раньше блокировал и запуск, и
			// импорт эталона: любая загрузка отвечала «файл свойств повреждён».
			// Явное восстановление возможно через ZIP-восстановление или
			// .bak; сейчас программа стартует без рабочих отметок.
			catalog, decodeErr := xlsx.DecodeNomenclatureCatalog(raw)
			if decodeErr != nil {
				fmt.Fprintf(os.Stderr, "Файл свойств не прочитан (%s): %v\n", loadedPath, decodeErr)
			} else {
				s.properties = catalog.Properties
				s.markStocks = catalog.MarkStocks
				if s.markStocks == nil {
					s.markStocks = make(map[string]float64)
				}
				s.nomenclature = catalog.Nomenclature
				s.propertiesSavedAt = catalog.SavedAt
				if s.propertiesSavedAt == "" {
					if info, err := os.Stat(loadedPath); err == nil {
						s.propertiesSavedAt = info.ModTime().Format(time.RFC3339)
					}
				}
				s.propertiesFileName = catalog.FileName
				if s.propertiesFileName == "" {
					s.propertiesFileName = "properties.json"
				}
			}
		}
		etalonPath := filepath.Join(filepath.Dir(latest), "etalon.json")
		var etalonReadErr error
		if raw, err := os.ReadFile(etalonPath); err == nil {
			catalog, decodeErr := xlsx.DecodeNomenclatureCatalog(raw)
			if decodeErr != nil {
				etalonReadErr = fmt.Errorf("эталон повреждён: %w", decodeErr)
			} else if len(catalog.Nomenclature) > 0 {
				s.etalon = catalog.Nomenclature
				s.etalonSource = catalog.FileName
				s.etalonSavedAt = catalog.SavedAt
				s.etalonStoredAt = catalog.StoredAt
				if s.etalonStoredAt == "" {
					s.etalonStoredAt = catalog.SavedAt
					if info, err := os.Stat(etalonPath); err == nil {
						s.etalonStoredAt = info.ModTime().Format(time.RFC3339)
					}
				}
			}
		} else if !os.IsNotExist(err) {
			etalonReadErr = err
		}
		if len(s.etalon) == 0 {
			// Повреждённый внутренний etalon.json раньше делал запуск и импорт
			// невозможными: любая загрузка эталона возвращала ошибку чтения
			// старого файла. Теперь это состояние без эталона, а пригодная
			// копия (JSON или Excel) по-прежнему восстанавливается.
			if recovered, recoverErr := s.recoverEtalonLocked(filepath.Dir(latest)); recoverErr != nil {
				fmt.Fprintf(os.Stderr, "Эталон не восстановлен: %v\n", recoverErr)
				if etalonReadErr != nil {
					fmt.Fprintf(os.Stderr, "Эталон не прочитан: %v\n", etalonReadErr)
				}
			} else if !recovered && etalonReadErr != nil {
				fmt.Fprintf(os.Stderr, "Эталон не прочитан: %v\n", etalonReadErr)
			}
		}
		if s.properties == nil {
			s.properties = make(map[string]bool)
		}
		s.propertiesLoaded = true
	}

	return nil
}
func (s *AppServer) handleProperties(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodPost {
		writeError(w, 405, "требуется GET или POST")
		return
	}
	var req struct {
		Properties map[string]bool    `json:"properties"`
		MarkStocks map[string]float64 `json:"markStocks"`
		RemoveKeys []string           `json:"removeKeys"`
		Persist    bool               `json:"persist"`
		Save       bool               `json:"save"`
	}
	if r.Method == http.MethodPost {
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<20)).Decode(&req); err != nil {
			writeError(w, 400, "ошибка чтения свойств")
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
	latest := filepath.Join(dir, "properties.json")
	wasLoaded := s.propertiesLoaded
	if err := s.loadPropertiesLocked(latest); err != nil {
		writeError(w, 500, err.Error())
		return
	}
	changed := !wasLoaded
	for _, key := range req.RemoveKeys {
		if _, ok := s.properties[key]; ok {
			changed = true
		}
		delete(s.properties, key)
		delete(s.nomenclature, key)
	}
	for key, value := range req.Properties {
		if prev, ok := s.properties[key]; !ok || prev != value {
			changed = true
		}
		s.properties[key] = value
		if !value {
			delete(s.markStocks, key)
		}
	}
	for key, stock := range req.MarkStocks {
		if stock > 0 && s.properties[key] {
			s.markStocks[key] = stock
		}
	}
	if changed && s.wb != nil {
		s.epoch.Add(1)
		s.report = forecast.CalculateExplicit(s.wb, s.params, s.overrides, s.orderExclusionsLocked(s.wb))
	}
	name := ""
	if req.Persist && !req.Save {
		if err := s.persistPropertiesLocked(dir); err != nil {
			writeError(w, 500, "Не удалось записать свойства в "+dir+": "+err.Error())
			return
		}
	}
	if req.Save {
		name, err = s.savePropertiesLocked(dir)
		if err != nil {
			writeError(w, 500, "Не удалось сохранить свойства в "+dir+": "+err.Error())
			return
		}
	}
	w.Header().Set("Content-Type", "application/json")
	result := map[string]any{"fileName": name, "directory": dir, "persisted": req.Persist || req.Save, "markedCount": countMarkedProperties(s.properties), "savedAt": s.propertiesSavedAt, "lastFileName": s.propertiesFileName}
	if r.Method == http.MethodGet || (!req.Persist && !req.Save) {
		result["properties"] = s.properties
		result["markStocks"] = s.markStocks
		result["nomenclature"] = s.catalogLocked().Nomenclature
		result["etalonLoaded"] = len(s.etalon) > 0
		result["etalonProperties"] = etalonProperties(s.etalon)
		result["etalonFileName"] = etalonFileName(s.etalonSavedAt)
		result["etalonSavedAt"] = s.etalonStoredAt
	}
	if changed && s.wb != nil {
		result["state"] = s.buildStateEnvelopeLocked()
	}
	_ = json.NewEncoder(w).Encode(result)
}

func countMarkedProperties(props map[string]bool) int {
	n := 0
	for _, v := range props {
		if v {
			n++
		}
	}
	return n
}

// Flush the temporary file before replacement, then verify the committed bytes.
// A unique temp name also avoids collisions with other running copies of the app.
func writeVerifiedProperties(path string, raw []byte) error {
	f, err := os.CreateTemp(filepath.Dir(path), ".properties-*.tmp")
	if err != nil {
		return err
	}
	temp := f.Name()
	defer os.Remove(temp)
	if _, err = f.Write(raw); err != nil {
		f.Close()
		return err
	}
	if err = f.Sync(); err != nil {
		f.Close()
		return err
	}
	if err = f.Close(); err != nil {
		return err
	}
	if err = os.Rename(temp, path); err != nil {
		return err
	}
	stored, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	if !bytes.Equal(stored, raw) {
		return fmt.Errorf("проверка записи файла не пройдена")
	}
	return nil
}

func (s *AppServer) persistPropertiesLocked(dir string) error {
	return s.writePropertiesCatalogLocked(dir, "properties.json", false)
}

// Commit metadata together with the catalog; failed writes never advance the status.
func (s *AppServer) writePropertiesCatalogLocked(dir, name string, snapshot bool) error {
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	catalog := s.catalogLocked()
	catalog.SavedAt = time.Now().Format(time.RFC3339)
	catalog.FileName = name
	raw, err := json.MarshalIndent(catalog, "", "  ")
	if err != nil {
		return err
	}
	if snapshot {
		if err = writeVerifiedProperties(filepath.Join(dir, name), raw); err != nil {
			return err
		}
	}
	path := filepath.Join(dir, "properties.json")
	if old, err := os.ReadFile(path); err == nil && json.Valid(old) && !bytes.Equal(old, raw) {
		if err = writeVerifiedProperties(path+".bak", old); err != nil {
			return err
		}
	}
	if err = writeVerifiedProperties(path, raw); err != nil {
		return err
	}
	s.propertiesSavedAt = catalog.SavedAt
	s.propertiesFileName = name
	return nil
}

func (s *AppServer) savePropertiesLocked(dir string) (string, error) {
	name := "Свойства Номенклатуры, " + time.Now().Format("02.01.2006, 15：04：05") + ".json"
	if err := s.writePropertiesCatalogLocked(dir, name, true); err != nil {
		return "", err
	}
	return name, nil
}

func (s *AppServer) handleExportProperties(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodPost {
		writeError(w, 405, "требуется GET или POST")
		return
	}
	s.mu.Lock()
	dir, err := s.propertiesDirLocked()
	if err != nil {
		s.mu.Unlock()
		writeError(w, 500, err.Error())
		return
	}
	if err := s.loadPropertiesLocked(filepath.Join(dir, "properties.json")); err != nil {
		s.mu.Unlock()
		writeError(w, 500, err.Error())
		return
	}
	records := s.catalogLocked().Nomenclature
	s.mu.Unlock()
	raw, err := xlsx.GenerateNomenclatureXLSX(records)
	if err != nil {
		writeError(w, 500, err.Error())
		return
	}
	w.Header().Set("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
	name := "Свойства Номенклатуры, " + time.Now().Format("02.01.2006, 15：04：05") + ".xlsx"
	if r.Method == http.MethodPost {
		s.saveExport(w, "Номенклатура", name, raw)
		return
	}
	w.Header().Set("Content-Disposition", `attachment; filename="properties.xlsx"; filename*=UTF-8''`+url.PathEscape(name))
	_, _ = w.Write(raw)
}
func (s *AppServer) handleImportProperties(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, 405, "требуется POST")
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 16<<20)
	if err := r.ParseMultipartForm(16 << 20); err != nil {
		writeError(w, 400, "ошибка загрузки файла")
		return
	}
	defer r.MultipartForm.RemoveAll()
	f, header, err := r.FormFile("file")
	if err != nil {
		writeError(w, 400, "выберите Excel-файл")
		return
	}
	defer f.Close()
	raw, err := io.ReadAll(f)
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	var imported map[string]model.NomenclatureRecord
	var marks map[string]bool
	if strings.HasSuffix(strings.ToLower(header.Filename), ".json") {
		var c model.NomenclatureCatalog
		c, err = xlsx.DecodeNomenclatureCatalog(raw)
		imported = c.Nomenclature
		marks = c.Properties
	} else {
		imported, err = xlsx.ParseNomenclatureXLSX(raw)
		marks = map[string]bool{}
		for k, v := range imported {
			marks[k] = v.Checked
		}
	}
	if err != nil {
		writeError(w, 400, err.Error())
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	dir, err := s.propertiesDirLocked()
	if err != nil {
		writeError(w, 500, err.Error())
		return
	}
	if err := s.loadPropertiesLocked(filepath.Join(dir, "properties.json")); err != nil {
		writeError(w, 500, err.Error())
		return
	}
	for k, v := range imported {
		s.nomenclature[k] = v
	}
	for k, v := range marks {
		s.properties[k] = v
	}
	if s.wb != nil {
		s.epoch.Add(1)
		s.report = forecast.CalculateExplicit(s.wb, s.params, s.overrides, s.orderExclusionsLocked(s.wb))
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{"properties": s.properties, "nomenclature": s.catalogLocked().Nomenclature, "imported": len(marks), "state": s.buildStateEnvelopeLocked()})
}

// Caller holds at least s.mu.RLock. Catalog entries are scoped to warehouse + nomenclature.
func (s *AppServer) orderExclusionsLocked(wb *model.WorkbookData) map[int]bool {
	rows := map[int]bool{}
	if wb != nil {
		idx := s.propertyBridgeIndexLocked()
		for _, it := range wb.Items {
			key := xlsx.NomenclaturePropertyKey(it.SKU, it.Group, it.Name, it.Warehouse)
			if propertyBridgeChecked(s.properties, idx, key, xlsx.NomenclaturePropertyKey("", it.Group, it.Name, it.Warehouse)) {
				rows[it.ExcelRow] = true
			}
		}
	}
	return rows
}

func (s *AppServer) orderExclusions(wb *model.WorkbookData) map[int]bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if dir, err := s.propertiesDirLocked(); err == nil {
		if err := s.loadPropertiesLocked(filepath.Join(dir, "properties.json")); err != nil {
			fmt.Fprintf(os.Stderr, "Чтение свойств: %v\n", err)
		}
	}
	return s.orderExclusionsLocked(wb)
}
