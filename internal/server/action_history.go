package server

import (
	"encoding/json"
	"fmt"
	"net/http"
	"os"

	"github.com/slchumak75-sketch/Ostatki-2/internal/forecast"
	"github.com/slchumak75-sketch/Ostatki-2/internal/model"
)

type supplierSubstitution struct {
	Original string `json:"original"`
	Current  string `json:"current"`
}

type actionHistorySnapshot struct {
	WorkbookID      uint64                       `json:"workbookId"`
	Params          model.ForecastParams         `json:"params"`
	Overrides       map[int]int                  `json:"overrides"`
	Properties      map[string]bool              `json:"properties"`
	Suppliers       []string                     `json:"suppliers"`
	SelectionActive bool                         `json:"selectionActive"`
	SupplierSubs    map[int]supplierSubstitution `json:"supplierSubs,omitempty"`
	NameOverrides   map[int]string                `json:"nameOverrides,omitempty"`
	NameOriginals   map[int]string                `json:"nameOriginals,omitempty"`
}

// History restores working data only, never the frozen reference or workbook.
func (s *AppServer) handleActionHistory(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodPost {
		writeError(w, 405, "требуется GET или POST")
		return
	}
	var snap actionHistorySnapshot
	if r.Method == http.MethodPost {
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<20)).Decode(&snap); err != nil {
			writeError(w, 400, "неверное состояние действия")
			return
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.wb == nil || s.report == nil {
		writeError(w, 409, "ведомость не загружена")
		return
	}
	if r.Method == http.MethodGet {
		props := s.catalogLocked().Properties
		subs := make(map[int]supplierSubstitution, len(s.supplierOriginals))
		for row, original := range s.supplierOriginals {
			if idx := s.indexOfExcelRowLocked(row); idx >= 0 {
				subs[row] = supplierSubstitution{Original: original, Current: s.wb.Items[idx].Supplier}
			}
		}
		writeJSON(w, 200, actionHistorySnapshot{WorkbookID: s.historyWorkbookID.Load(), Params: s.params, Overrides: s.overrides, Properties: props, Suppliers: s.sortedSelectedSuppliersLocked(), SelectionActive: s.supplierSelectionActive, SupplierSubs: subs, NameOverrides: s.nameOverridesCopyLocked(), NameOriginals: s.nameOriginalsCopyLocked()})
		return
	}
	if snap.WorkbookID != s.historyWorkbookID.Load() {
		writeError(w, 409, "ведомость изменилась; история недействительна")
		return
	}
	valid := map[int]bool{}
	for _, it := range s.wb.Items {
		valid[it.ExcelRow] = true
	}
	for row, qty := range snap.Overrides {
		if !valid[row] || qty < 0 {
			writeError(w, 400, "неверная строка заказа")
			return
		}
	}
	if snap.Properties == nil || snap.Overrides == nil {
		writeError(w, 400, "неполное состояние действия")
		return
	}
	for row := range snap.SupplierSubs {
		if !valid[row] {
			writeError(w, 400, "неверная строка подмены поставщика")
			return
		}
	}
	for row := range snap.NameOverrides { if !valid[row] { writeError(w, 400, "неверная строка названия номенклатуры"); return } }
	for row := range snap.NameOriginals { if !valid[row] { writeError(w, 400, "неверная исходная строка номенклатуры"); return } }
	oldProps, oldRecords, oldReport := s.properties, s.nomenclature, s.report
	oldNameOverrides, oldNameOriginals := s.nameOverridesCopyLocked(), s.nameOriginalsCopyLocked()
	oldSubs := make(map[int]supplierSubstitution, len(s.supplierOriginals))
	for row, original := range s.supplierOriginals {
		if idx := s.indexOfExcelRowLocked(row); idx >= 0 {
			oldSubs[row] = supplierSubstitution{Original: original, Current: s.wb.Items[idx].Supplier}
		}
	}
	if len(snap.SupplierSubs) > 0 || len(oldSubs) > 0 {
		if !s.applySupplierSubstitutionsLocked(snap.SupplierSubs) {
			s.applySupplierSubstitutionsLocked(oldSubs)
			writeError(w, 400, "неверная строка подмены поставщика")
			return
		}
	}
	if err := s.applyNameOverridesLocked(snap.NameOverrides, snap.NameOriginals); err != nil {
		if len(oldSubs) > 0 || len(s.supplierOriginals) > 0 { s.applySupplierSubstitutionsLocked(oldSubs) }
		writeError(w, 500, "не удалось восстановить название номенклатуры: "+err.Error())
		return
	}
	records := make(map[string]model.NomenclatureRecord, len(s.nomenclature))
	for key, value := range s.nomenclature {
		value.Checked = snap.Properties[key]
		records[key] = value
	}
	props := make(map[string]bool, len(s.properties)+len(snap.Properties))
	for key := range s.properties {
		props[key] = false
	}
	for key, value := range snap.Properties {
		props[key] = value
	}
	s.properties = props
	s.nomenclature = records
	params := forecast.NormalizeParams(snap.Params)
	s.report = forecast.CalculateExplicit(s.wb, params, snap.Overrides, s.orderExclusionsLocked(s.wb))
	dir, err := s.propertiesDirLocked()
	if err == nil {
		err = s.persistPropertiesLocked(dir)
	}
	if err != nil {
		s.properties = oldProps
		s.nomenclature = oldRecords
		_ = s.applyNameOverridesLocked(oldNameOverrides, oldNameOriginals)
		s.report = oldReport
		if len(oldSubs) > 0 || len(s.supplierOriginals) > 0 {
			s.applySupplierSubstitutionsLocked(oldSubs)
		}
		writeError(w, 500, "не удалось сохранить отмену действия: "+err.Error())
		return
	}
	s.params = params
	s.overrides = snap.Overrides
	s.supplierSelectionActive = snap.SelectionActive
	s.selectedSuppliers = map[string]bool{}
	for _, supplier := range snap.Suppliers {
		s.selectedSuppliers[supplier] = true
	}
	// Подмены из восстановленного состояния переносим в постоянное хранилище.
	if dir, derr := s.propertiesDirLocked(); derr == nil {
		if perr := s.persistSupplierOverridesLocked(dir); perr != nil {
			fmt.Fprintf(os.Stderr, "Подмены поставщиков при восстановлении истории: %v\n", perr)
		}
	}
	s.epoch.Add(1)
	writeJSON(w, 200, map[string]any{"state": s.buildStateEnvelopeLocked(), "properties": s.properties, "nomenclature": s.catalogLocked().Nomenclature})
}
