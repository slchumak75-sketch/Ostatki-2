package server

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"unicode"

	"github.com/slchumak75-sketch/Ostatki-2/internal/xlsx"
)

type nameOverrideRequest struct {
	ExcelRow int    `json:"excelRow"`
	Name     string `json:"name"`
}

// handleNameOverride edits a single nomenclature cell in the active workbook.
// The edited text is kept in the source XLSX bytes and in the saved-state map,
// so both in-place exports and saved-database reloads retain the change.
func (s *AppServer) handleNameOverride(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "требуется метод POST")
		return
	}
	s.touchHeartbeat()
	var req nameOverrideRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "некорректный запрос: "+err.Error())
		return
	}
	req.Name = cleanNomenclatureName(req.Name)
	if len([]rune(req.Name)) > 500 {
		writeError(w, http.StatusBadRequest, "название номенклатуры не должно превышать 500 символов")
		return
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	if s.wb == nil || s.report == nil {
		writeError(w, http.StatusBadRequest, "ведомость не загружена")
		return
	}
	idx := s.indexOfExcelRowLocked(req.ExcelRow)
	if idx < 0 {
		writeError(w, http.StatusBadRequest, "неверная строка ведомости")
		return
	}
	if s.wb.Items[idx].Name != req.Name {
		original := s.wb.Items[idx].Name
		col := s.wb.NameCol
		if col <= 0 { col = 4 }
		updated, err := xlsx.WriteTextColumnLossless(s.rawXLSX, col, map[int]string{req.ExcelRow: req.Name})
		if err != nil {
			writeError(w, http.StatusInternalServerError, "не удалось сохранить название в XLSX: "+err.Error())
			return
		}
		s.rawXLSX = updated
		s.wb.Items[idx].Name = req.Name
		if s.nameOriginals == nil { s.nameOriginals = make(map[int]string) }
		if _, tracked := s.nameOriginals[req.ExcelRow]; !tracked { s.nameOriginals[req.ExcelRow] = original }
		if s.nameOverrides == nil { s.nameOverrides = make(map[int]string) }
		s.nameOverrides[req.ExcelRow] = req.Name
		for i := range s.report.Items {
			if s.report.Items[i].ExcelRow == req.ExcelRow { s.report.Items[i].Name = req.Name; break }
		}
		s.dirtySinceSave = true
	}
	writeJSONForRequest(w, r, http.StatusOK, s.buildStateEnvelopeLocked())
}

func cleanNomenclatureName(value string) string {
	value = strings.Map(func(r rune) rune {
		switch r {
		case '\r', '\n': return ' '
		}
		if unicode.IsControl(r) && r != '\t' { return -1 }
		return r
	}, value)
	return strings.TrimSpace(value)
}

func (s *AppServer) nameOverridesCopyLocked() map[int]string {
	out := make(map[int]string, len(s.nameOverrides))
	for row, value := range s.nameOverrides { out[row] = value }
	return out
}

func (s *AppServer) nameOriginalsCopyLocked() map[int]string {
	out := make(map[int]string, len(s.nameOriginals))
	for row, value := range s.nameOriginals { out[row] = value }
	return out
}

// applyNameOverridesLocked restores the name values represented by a history
// entry. For previously edited rows, omitted overrides mean restore the first
// observed value from originals.
func (s *AppServer) applyNameOverridesLocked(overrides, originals map[int]string) error {
	updates := make(map[int]string, len(s.nameOriginals)+len(originals)+len(overrides))
	for row, name := range s.nameOriginals { updates[row] = name }
	for row, name := range originals { updates[row] = name }
	for row, name := range overrides { updates[row] = name }
	col := s.wb.NameCol
	if col <= 0 { col = 4 }
	updated, err := xlsx.WriteTextColumnLossless(s.rawXLSX, col, updates)
	if err != nil { return err }
	indexes := make(map[int]int, len(updates))
	for row := range updates {
		idx := s.indexOfExcelRowLocked(row)
		if idx < 0 { return fmt.Errorf("строка %d отсутствует в ведомости", row) }
		indexes[row] = idx
	}
	for row, name := range updates { s.wb.Items[indexes[row]].Name = name }
	for i := range s.report.Items {
		if name, ok := updates[s.report.Items[i].ExcelRow]; ok { s.report.Items[i].Name = name }
	}
	s.rawXLSX = updated
	s.nameOverrides = make(map[int]string, len(overrides))
	for row, name := range overrides { s.nameOverrides[row] = name }
	s.nameOriginals = make(map[int]string, len(originals))
	for row, name := range originals { s.nameOriginals[row] = name }
	return nil
}
