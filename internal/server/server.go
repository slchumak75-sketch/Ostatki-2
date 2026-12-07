package server

import (
	"bytes"
	"compress/gzip"
	"embed"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"runtime/debug"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/slchumak75-sketch/Ostatki-2/internal/forecast"
	"github.com/slchumak75-sketch/Ostatki-2/internal/model"
	"github.com/slchumak75-sketch/Ostatki-2/internal/xlsx"
)

//go:embed web/*
var embeddedWeb embed.FS

// uiTheme — дизайн интерфейса, вшитый в сборку. Батч-48/52: дизайн
// вшивается в сборку при отдаче index.html; с батча-52 вариант один —
// «Острова+» (макет №6, релиз variant-7.50; индекс релиза растёт с каждой публикацией). Значение переопределяется:
//   -ldflags "-H=windowsgui -X internal/server.uiTheme=islands"
// Доступное значение: islands (warm — только fallback-токены :root).
var uiTheme = "warm"

// AppServer управляет состоянием открытой книги Excel, расчётами и HTTP GUI.
type AppServer struct {
	properties              map[string]bool
	markStocks              map[string]float64
	nomenclature            map[string]model.NomenclatureRecord
	propBridgeIdx           map[string][]string
	propBridgeLen           int
	etalon                  map[string]model.NomenclatureRecord
	etalonSource            string
	etalonSavedAt           string
	etalonStoredAt          string
	propertiesSavedAt       string
	propertiesFileName      string
	propertiesLoaded        bool
	mu                      sync.RWMutex
	epoch                   atomic.Uint64
	historyWorkbookID       atomic.Uint64
	wb                      *model.WorkbookData
	rawXLSX                 []byte
	params                  model.ForecastParams
	overrides               map[int]int
	supplierOriginals       map[int]string
	nameOverrides           map[int]string
	nameOriginals           map[int]string
	selectedSuppliers       map[string]bool
	supplierSelectionActive bool
	sourceFileName          string
	savedDBPath             string
	savedDBName             string
	lastSavedAt             string
	customSaveDir           string
	settingsMu              sync.Mutex
	settingsLoaded          bool
	settings                userSettings
	uiState                 model.SavedUIState
	report                  *model.CalculationReport
	dirtySinceSave          bool
	desktopMode             bool

	hbMu             sync.Mutex
	hasSeenClient    bool
	lastBeat         time.Time
	clientDetachedAt time.Time
	shutdownCh       chan struct{}
	shutdownOnce     sync.Once
}

type stateEnvelope struct {
	HistoryWorkbookID       uint64                   `json:"historyWorkbookId"`
	HasWorkbook             bool                     `json:"hasWorkbook"`
	CanSaveInPlace          bool                     `json:"canSaveInPlace"`
	DesktopMode             bool                     `json:"desktopMode"`
	FilePath                string                   `json:"filePath,omitempty"`
	SourceFileName          string                   `json:"sourceFileName,omitempty"`
	SavedFileName           string                   `json:"savedFileName,omitempty"`
	LastSavedAt             string                   `json:"lastSavedAt,omitempty"`
	Overrides               map[int]int              `json:"overrides,omitempty"`
	SupplierOriginals       map[int]string           `json:"supplierOriginals,omitempty"`
	NameOverrides           map[int]string           `json:"nameOverrides,omitempty"`
	NameOriginals           map[int]string           `json:"nameOriginals,omitempty"`
	SupplierSelectionActive bool                     `json:"supplierSelectionActive"`
	SelectedSuppliers       []string                 `json:"selectedSuppliers,omitempty"`
	UIState                 model.SavedUIState       `json:"uiState"`
	Report                  *model.CalculationReport `json:"report,omitempty"`
	ImportSummary           *importSummary           `json:"importSummary,omitempty"`
}

// importSummary — итог загрузки заказа в ведомость (батч-36).
type importSummary struct {
	Applied   int      `json:"applied"`
	Cleared   int      `json:"cleared"`
	Unmatched []string `json:"unmatched,omitempty"`
	Total     int      `json:"total"`
}

// New создаёт новый экземпляр AppServer.
func New(desktopMode bool) *AppServer {
	s := &AppServer{
		params:            model.DefaultParams(),
		overrides:         make(map[int]int),
		selectedSuppliers: make(map[string]bool),
		uiState:           defaultSavedUIState(),
		desktopMode:       desktopMode,
		lastBeat:          time.Now(),
		shutdownCh:        make(chan struct{}),
	}
	return s
}

func (s *AppServer) buildStateEnvelopeLocked() stateEnvelope {
	overridesCopy := make(map[int]int, len(s.overrides))
	for k, v := range s.overrides {
		overridesCopy[k] = v
	}
	env := stateEnvelope{
		HistoryWorkbookID:       s.historyWorkbookID.Load(),
		HasWorkbook:             s.wb != nil && s.report != nil,
		CanSaveInPlace:          s.wb != nil && s.wb.FilePath != "",
		DesktopMode:             s.desktopMode,
		SourceFileName:          s.sourceFileName,
		SavedFileName:           s.savedDBName,
		LastSavedAt:             s.lastSavedAt,
		Overrides:               overridesCopy,
		SupplierOriginals:       s.supplierOriginalsCopyLocked(),
		NameOverrides:           s.nameOverridesCopyLocked(),
		NameOriginals:           s.nameOriginalsCopyLocked(),
		SupplierSelectionActive: s.supplierSelectionActive,
		SelectedSuppliers:       s.sortedSelectedSuppliersLocked(),
		UIState:                 s.uiState,
		Report:                  s.report,
	}
	if s.wb != nil {
		env.FilePath = s.wb.FilePath
	}
	return env
}

// LoadWorkbookFromPath загружает ведомость с диска и выполняет первичный расчёт
// (если открыт файл сохранённой ведомости, автоматически восстанавливает всё её состояние).
func (s *AppServer) LoadWorkbookFromPath(filePath string) error {
	wb, raw, err := xlsx.ReadFile(filePath)
	if err != nil {
		return err
	}
	if snap, snapErr := xlsx.ExtractSavedDatabaseSnapshot(raw); snapErr == nil && snap != nil {
		if err := s.restoreSavedDatabaseBytes(raw, filepath.Base(filePath), filePath); err != nil {
			return err
		}
		s.mu.Lock()
		if s.wb != nil {
			s.wb.FilePath = filePath
		}
		s.mu.Unlock()
		return nil
	}

	excludedRows := s.orderExclusions(wb)
	s.mu.Lock()
	defer s.mu.Unlock()
	s.catalogLocked()
	s.historyWorkbookID.Add(1)
	s.wb = wb
	s.rawXLSX = raw
	s.overrides = make(map[int]int)
	s.supplierOriginals = make(map[int]string)
	s.nameOverrides = make(map[int]string)
	s.nameOriginals = make(map[int]string)
	s.selectedSuppliers = make(map[string]bool)
	s.supplierSelectionActive = false
	s.uiState = defaultSavedUIState()
	s.sourceFileName = wb.FileName
	s.savedDBPath = ""
	s.savedDBName = ""
	s.lastSavedAt = ""
	s.params = s.preferredParamsLocked()
	s.report = forecast.CalculateExplicit(s.wb, s.params, s.overrides, excludedRows)
	// Подмены поставщиков, сохранённые для этого файла ведомости, восстанавливаются
	// из хранилища свойств: текущий поставщик строки — из хранилища, исходный —
	// в supplierOriginals (клиент окрасит «+» при несовпадении).
	if err := s.applyStoredSupplierOverridesLocked(); err != nil {
		fmt.Fprintf(os.Stderr, "Подмены поставщиков при загрузке ведомости: %v\n", err)
	}
	return nil
}

// LoadWorkbookFromBytes загружает новую ведомость из памяти (кнопка «Загрузить новую ведомость»).
// Парсинг и тяжёлый расчёт выполняются вне глобальной блокировки, чтобы кнопка «Очистить ведомость»
// срабатывала мгновенно даже при загрузке очень больших ведомостей.
func (s *AppServer) LoadWorkbookFromBytes(raw []byte, fileName string) error {
	startEpoch := s.epoch.Load()
	wb, err := xlsx.ParseBytes(raw, fileName)
	if err != nil {
		return err
	}
	if s.epoch.Load() != startEpoch {
		return nil
	}

	s.mu.RLock()
	p := s.preferredParamsLocked()
	s.mu.RUnlock()
	emptyOverrides := make(map[int]int)
	rep := forecast.CalculateExplicit(wb, p, emptyOverrides, s.orderExclusions(wb))

	s.mu.Lock()
	defer s.mu.Unlock()
	if s.epoch.Load() != startEpoch {
		return nil
	}
	s.catalogLocked()
	s.historyWorkbookID.Add(1)
	s.wb = wb
	s.rawXLSX = raw
	s.overrides = make(map[int]int)
	s.supplierOriginals = make(map[int]string)
	s.nameOverrides = make(map[int]string)
	s.nameOriginals = make(map[int]string)
	s.selectedSuppliers = make(map[string]bool)
	s.supplierSelectionActive = false
	s.uiState = defaultSavedUIState()
	s.sourceFileName = fileName
	s.savedDBPath = ""
	s.savedDBName = ""
	s.lastSavedAt = ""
	s.params = p
	s.report = rep
	s.dirtySinceSave = false
	// Подмены поставщиков, сохранённые для этого файла ведомости, восстанавливаются
	// из хранилища свойств (см. LoadWorkbookFromPath).
	if err := s.applyStoredSupplierOverridesLocked(); err != nil {
		fmt.Fprintf(os.Stderr, "Подмены поставщиков при загрузке ведомости из байтов: %v\n", err)
	}
	return nil
}

// ClearDatabase мгновенно очищает загруженную ведомость ведомости, отменяет фоновые расчёты старой эпохи
// и возвращает освобождённую оперативную память системе.
func (s *AppServer) ClearDatabase() {
	s.epoch.Add(1)
	s.mu.Lock()
	s.catalogLocked()
	s.historyWorkbookID.Add(1)
	s.wb = nil
	s.rawXLSX = nil
	s.overrides = make(map[int]int)
	s.supplierOriginals = make(map[int]string)
	s.nameOverrides = make(map[int]string)
	s.nameOriginals = make(map[int]string)
	s.selectedSuppliers = make(map[string]bool)
	s.supplierSelectionActive = false
	s.uiState = defaultSavedUIState()
	s.sourceFileName = ""
	s.savedDBPath = ""
	s.savedDBName = ""
	s.lastSavedAt = ""
	s.params = model.DefaultParams()
	s.report = nil
	s.mu.Unlock()

	go debug.FreeOSMemory()
}

// ShutdownChan закрывается, когда десктопное окно на Windows закрыто пользователем.
func (s *AppServer) ShutdownChan() <-chan struct{} {
	return s.shutdownCh
}

// StartDesktopWatchdog завершает неподключившийся запуск или подтверждённое
// отсоединение страницы без последующего подключения.
// После подключения молчание браузера не означает закрытие: таймеры могут быть
// приостановлены сворачиванием, сном Windows или фоновым ограничением Chromium.
func (s *AppServer) StartDesktopWatchdog(idleTimeout time.Duration) {
	if !s.desktopMode {
		return
	}
	started := time.Now()
	go func() {
		ticker := time.NewTicker(2 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-s.shutdownCh:
				return
			case <-ticker.C:
				s.hbMu.Lock()
				seen := s.hasSeenClient
				detachedAt := s.clientDetachedAt
				s.hbMu.Unlock()

				if !detachedAt.IsZero() && time.Since(detachedAt) > idleTimeout {
					s.triggerShutdown()
					return
				}
				// Если окно не подключилось вообще в течение 90 секунд
				if !seen && time.Since(started) > 90*time.Second {
					s.triggerShutdown()
					return
				}
			}
		}
	}()
}

func (s *AppServer) triggerShutdown() {
	s.shutdownOnce.Do(func() {
		s.saveOnShutdownLocked()
	})
	s.closeShutdownChan()
}

// saveOnShutdownLocked выполняет сохранение свойств и несохранённых правок
// ведомости при выходе. Вызывается только один раз через shutdownOnce.
func (s *AppServer) saveOnShutdownLocked() {
	s.mu.Lock()
	if s.propertiesLoaded {
		dir, err := s.propertiesDirLocked()
		if err == nil {
			_, err = s.savePropertiesLocked(dir)
		}
		if err != nil {
			fmt.Fprintf(os.Stderr, "Сохранение свойств при выходе: %v\n", err)
		}
	}
	// Батч-38: несохранённые правки ведомости (заказы, параметры, замены
	// поставщиков) не должны пропадать при закрытии окна крестиком или
	// завершении процесса: страница в этот момент уже не отвечает и
	// клиентское сохранение (кнопка «Сохранить» в диалоге) не выполняется.
	if s.dirtySinceSave && s.wb != nil && s.report != nil && len(s.rawXLSX) > 0 {
		res, err := s.saveDatabaseCoreLocked()
		if err != nil {
			fmt.Fprintf(os.Stderr, "Автосохранение ведомости при закрытии: %v\n", err)
		} else {
			fmt.Fprintf(os.Stderr, "Ведомость сохранена при закрытии: %s (%s)\n", res.FileName, res.FilePath)
		}
	}
	s.mu.Unlock()
}

// closeShutdownChan закрывает shutdownCh, чтобы main.go завершил процесс.
// Может вызываться повторно — безопасно даже если канал уже закрыт.
func (s *AppServer) closeShutdownChan() {
	defer func() { _ = recover() }()
	select {
	case <-s.shutdownCh:
		// уже закрыт
	default:
		close(s.shutdownCh)
	}
}

// Shutdown инициирует завершение: сохранение свойств и несохранённых правок
// ведомости (батч-38), затем закрытие ShutdownChan. Вызывается из main при
// получении сигнала завершения процесса и из watchdog/desktop-пути.
func (s *AppServer) Shutdown() {
	s.triggerShutdown()
}

// Handler возвращает настроенный HTTP-маршрутизатор со встроенным HTML GUI и REST API.
func (s *AppServer) Handler() http.Handler {
	mux := http.NewServeMux()

	mux.HandleFunc("/api/health", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]any{"status": "ok"})
	})
	mux.HandleFunc("/api/column-widths", s.handleColumnWidths)
	mux.HandleFunc("/api/toolbar-layout", s.handleToolbarLayout)
	mux.HandleFunc("/api/properties", s.handleProperties)
	mux.HandleFunc("/api/properties/export", s.handleExportProperties)
	mux.HandleFunc("/api/properties/backup", s.handleBackupProperties)
	mux.HandleFunc("/api/properties/import", s.handleImportProperties)
	mux.HandleFunc("/api/etalon/backup", s.handleBackupEtalon)
	mux.HandleFunc("/api/etalon/preview", s.handleReferencePreview)
	mux.HandleFunc("/api/etalon/history", s.handleReferenceHistory)
	mux.HandleFunc("/api/etalon/save-confirmed", s.handleSaveEtalon)
	mux.HandleFunc("/api/etalon/compare/export", s.handleCompareEtalon)
	mux.HandleFunc("/api/workbook/check", s.handleWorkbookCheck)
	mux.HandleFunc("/api/backup/full", s.handleFullBackup)
	mux.HandleFunc("/api/backup/restore", s.handleFullRestore)
	mux.HandleFunc("/api/etalon/save", s.handleSaveEtalon)
	mux.HandleFunc("/api/etalon/export", s.handleExportEtalon)
	mux.HandleFunc("/api/etalon/compare", s.handleCompareEtalon)
	mux.HandleFunc("/api/etalon/import", s.handleImportEtalon)
	mux.HandleFunc("/api/state", s.handleGetState)
	mux.HandleFunc("/api/action-history", s.handleActionHistory)
	mux.HandleFunc("/api/params", s.handleUpdateParams)
	mux.HandleFunc("/api/override", s.handleOverride)
	mux.HandleFunc("/api/orders/fill", s.handleFillOrder)
	mux.HandleFunc("/api/settings/paths", s.handleSavePaths)
	mux.HandleFunc("/api/settings/mail", s.handleMailSettings)
	mux.HandleFunc("/api/settings/save-all", s.handleSaveAllSettings)
	mux.HandleFunc("/api/settings/mail-test", s.handleMailTest)
	mux.HandleFunc("/api/settings/pick-folder", s.handlePickFolder)
	mux.HandleFunc("/api/settings/pick-file", s.handlePickFile)
	mux.HandleFunc("/api/update/apply", s.handleUpdateApply)
	mux.HandleFunc("/api/supplier-emails", s.handleSupplierEmails)
	mux.HandleFunc("/api/supplier-emails/remove", s.handleSupplierEmailRemove)
	mux.HandleFunc("/api/orders/send-mail", s.handleSendSupplierOrderMail)
	mux.HandleFunc("/api/orders/sent-marks", s.handleOrderSentMarks)
	mux.HandleFunc("/api/supplier-override", s.handleSupplierOverride)
	mux.HandleFunc("/api/name-override", s.handleNameOverride)
	mux.HandleFunc("/api/selected-suppliers", s.handleSelectedSuppliers)
	mux.HandleFunc("/api/upload", s.handleUpload)
	mux.HandleFunc("/api/import/order", s.handleImportOrder)
	mux.HandleFunc("/api/clear", s.handleClearDatabase)
	mux.HandleFunc("/api/db/save", s.handleSaveDatabase)
	mux.HandleFunc("/api/db/list", s.handleListSavedDatabases)
	mux.HandleFunc("/api/db/load", s.handleLoadSavedDatabaseFromDisk)
	mux.HandleFunc("/api/db/upload", s.handleUploadSavedDatabase)
	mux.HandleFunc("/api/db/download", s.handleDownloadSavedDatabase)
	mux.HandleFunc("/api/save-inplace", s.handleSaveInPlace)
	mux.HandleFunc("/api/export/xlsx", s.handleExportFilledXLSX)
	mux.HandleFunc("/api/export/orders", s.handleExportOrdersXLSX)
	mux.HandleFunc("/api/export/supplier-order", s.handleExportSingleSupplierOrderXLSX)
	mux.HandleFunc("/api/export/staryo", s.handleExportStaryoXLSX)
	mux.HandleFunc("/api/export/radar", s.handleExportRadar)
	mux.HandleFunc("/api/export/scan-table", s.handleExportScanTable)
	mux.HandleFunc("/api/heartbeat", s.handleHeartbeat)
	mux.HandleFunc("/api/client-detach", s.handleClientDetach)
	mux.HandleFunc("/api/shutdown", s.handleShutdown)

	subFS, err := fs.Sub(embeddedWeb, "web")
	if err != nil {
		panic(err)
	}
	fileServer := http.FileServer(http.FS(subFS))
	// Батч-48: index.html отдаётся с data-theme, вшитым в сборку, —
	// каждый вариант программы (7.1…7.5) несёт свой дизайн.
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/" && r.URL.Path != "/index.html" {
			// Батч-64: интерфейс не кэшируется — WebView всегда берёт файлы текущей сборки.
			w.Header().Set("Cache-Control", "no-store")
			fileServer.ServeHTTP(w, r)
			return
		}
		src, err := fs.ReadFile(embeddedWeb, "web/index.html")
		if err != nil {
			http.NotFound(w, r)
			return
		}
		html := bytes.Replace(src, []byte("<body>"), []byte(`<body data-theme="`+uiTheme+`">`), 1)
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		_, _ = w.Write(html)
	})

	return withPermissiveHeaders(mux)
}

var gzipWriterPool = sync.Pool{
	New: func() any {
		gw, _ := gzip.NewWriterLevel(io.Discard, gzip.BestSpeed)
		return gw
	},
}

func (s *AppServer) handleGetState(w http.ResponseWriter, r *http.Request) {
	s.touchHeartbeat()
	s.mu.RLock()
	env := s.buildStateEnvelopeLocked()
	s.mu.RUnlock()

	writeJSONForRequest(w, r, http.StatusOK, env)
}

func (s *AppServer) handleUpdateParams(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "требуется метод POST")
		return
	}
	s.touchHeartbeat()
	var incoming model.ForecastParams
	if err := json.NewDecoder(r.Body).Decode(&incoming); err != nil {
		writeError(w, http.StatusBadRequest, "некорректный JSON параметров: "+err.Error())
		return
	}

	normParams := forecast.NormalizeParams(incoming)

	s.mu.Lock()
	startEpoch := s.epoch.Load()
	s.params = normParams
	s.dirtySinceSave = true
	wb := s.wb
	excludedRows := s.orderExclusionsLocked(wb)
	var overridesCopy map[int]int
	if wb != nil {
		overridesCopy = make(map[int]int, len(s.overrides))
		for k, v := range s.overrides {
			overridesCopy[k] = v
		}
	}
	s.mu.Unlock()

	// Б77: «Конфигурация» сохраняется автоматически при каждом изменении.
	s.persistConfigParams(normParams)

	var rep *model.CalculationReport
	if wb != nil {
		rep = forecast.CalculateExplicit(wb, normParams, overridesCopy, excludedRows)
	}

	s.mu.Lock()
	if s.epoch.Load() != startEpoch {
		// Во время расчёта пользователь нажал «Очистить ведомость» или загрузил другой файл
		env := s.buildStateEnvelopeLocked()
		s.mu.Unlock()
		writeJSONForRequest(w, r, http.StatusOK, env)
		return
	}
	s.report = rep
	env := s.buildStateEnvelopeLocked()
	s.mu.Unlock()

	writeJSONForRequest(w, r, http.StatusOK, env)
}

func (s *AppServer) handleOverride(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "требуется метод POST")
		return
	}
	s.touchHeartbeat()
	var req struct {
		ExcelRow int  `json:"excelRow"`
		Value    int  `json:"value"`
		Clear    bool `json:"clear"`
		ClearAll bool `json:"clearAll"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "некорректный запрос: "+err.Error())
		return
	}

	s.mu.Lock()
	if s.wb == nil {
		s.mu.Unlock()
		writeError(w, http.StatusBadRequest, "файл Excel не загружен")
		return
	}
	startEpoch := s.epoch.Load()
	if req.ClearAll {
		s.overrides = make(map[int]int)
	} else if req.Clear {
		delete(s.overrides, req.ExcelRow)
	} else if req.ExcelRow > 0 {
		if req.Value < 0 {
			req.Value = 0
		}
		s.overrides[req.ExcelRow] = req.Value
	}
	s.dirtySinceSave = true
	wb := s.wb
	params := s.params
	excludedRows := s.orderExclusionsLocked(wb)
	overridesCopy := make(map[int]int, len(s.overrides))
	for k, v := range s.overrides {
		overridesCopy[k] = v
	}
	s.mu.Unlock()

	rep := forecast.CalculateExplicit(wb, params, overridesCopy, excludedRows)

	s.mu.Lock()
	if s.epoch.Load() != startEpoch || s.wb == nil {
		env := s.buildStateEnvelopeLocked()
		s.mu.Unlock()
		writeJSONForRequest(w, r, http.StatusOK, env)
		return
	}
	s.report = rep
	env := s.buildStateEnvelopeLocked()
	s.mu.Unlock()

	writeJSONForRequest(w, r, http.StatusOK, env)
}

func (s *AppServer) handleSelectedSuppliers(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "требуется метод POST")
		return
	}
	s.touchHeartbeat()
	var req struct {
		Suppliers []string `json:"suppliers"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "некорректный запрос: "+err.Error())
		return
	}

	s.mu.Lock()
	s.supplierSelectionActive = true
	s.selectedSuppliers = make(map[string]bool, len(req.Suppliers))
	for _, sup := range req.Suppliers {
		trimmed := strings.TrimSpace(sup)
		if trimmed == "" {
			trimmed = "(Поставщик не указан)"
		}
		s.selectedSuppliers[trimmed] = true
	}
	s.mu.Unlock()

	writeJSON(w, http.StatusOK, map[string]any{
		"ok":    true,
		"count": len(req.Suppliers),
	})
}

// reportForExportLocked строит срез расчёта для выгрузки в Excel с учётом
// отмеченных галочками поставщиков (не меняя авторасчёт в самой ведомости).
func (s *AppServer) reportForExportLocked() *model.CalculationReport {
	if s.wb == nil || s.report == nil {
		return nil
	}
	if !s.supplierSelectionActive {
		return s.report
	}
	effOverrides := make(map[int]int, len(s.wb.Items))
	for k, v := range s.overrides {
		effOverrides[k] = v
	}
	for _, item := range s.wb.Items {
		supKey := strings.TrimSpace(item.Supplier)
		if supKey == "" {
			supKey = "(Поставщик не указан)"
		}
		if !s.selectedSuppliers[supKey] {
			effOverrides[item.ExcelRow] = 0
		}
	}
	rep := forecast.CalculateExplicit(s.wb, s.params, effOverrides, s.orderExclusionsLocked(s.wb))
	return rep
}

func (s *AppServer) handleClearDatabase(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost && r.Method != http.MethodGet {
		writeError(w, http.StatusMethodNotAllowed, "требуется метод POST или GET")
		return
	}
	s.touchHeartbeat()
	s.ClearDatabase()
	s.mu.RLock()
	env := s.buildStateEnvelopeLocked()
	s.mu.RUnlock()
	writeJSONForRequest(w, r, http.StatusOK, env)
}

func (s *AppServer) handleUpload(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "требуется метод POST")
		return
	}
	s.touchHeartbeat()
	if err := r.ParseMultipartForm(512 << 20); err != nil {
		writeError(w, http.StatusBadRequest, "ошибка чтения формы: "+err.Error())
		return
	}
	file, hdr, err := r.FormFile("file")
	if err != nil {
		writeError(w, http.StatusBadRequest, "не передан файл Excel: "+err.Error())
		return
	}
	defer file.Close()

	raw, err := io.ReadAll(file)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "ошибка чтения потока: "+err.Error())
		return
	}
	if err := s.LoadWorkbookFromBytes(raw, hdr.Filename); err != nil {
		writeError(w, http.StatusBadRequest, "не удалось разобрать Excel-файл: "+err.Error())
		return
	}
	s.handleGetState(w, r)
}

func (s *AppServer) handleSaveInPlace(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "требуется метод POST")
		return
	}
	s.touchHeartbeat()

	s.mu.Lock()
	defer s.mu.Unlock()
	if s.wb == nil || s.report == nil || len(s.rawXLSX) == 0 {
		writeError(w, http.StatusBadRequest, "нет активной книги для сохранения")
		return
	}
	if s.wb.FilePath == "" {
		writeError(w, http.StatusBadRequest, "файл был загружен через браузер — используйте «Скачать Excel»")
		return
	}

	exportRep := s.reportForExportLocked()
	orders := forecast.ExtractOrdersMap(exportRep)
	outBytes, err := xlsx.WriteOrderColumnLossless(
		s.rawXLSX,
		s.wb.HeaderRow,
		s.wb.OrderCol,
		s.params.ColumnHeader,
		orders,
		s.params.WriteZeroValues,
	)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "ошибка формирования XLSX: "+err.Error())
		return
	}
	var savedSnapshot *model.SavedDatabaseSnapshot
	if s.savedDBName != "" {
		now := time.Now()
		whLabel := resolveWarehouseLabel(s.wb, s.uiState)
		savedSnapshot = s.savedDatabaseSnapshotLocked(s.savedDBName, whLabel, now)
		outBytes, err = xlsx.BuildSavedDatabaseXLSX(outBytes, s.wb.HeaderRow, s.wb.OrderCol, s.params.ColumnHeader, orders, s.params.WriteZeroValues, savedSnapshot)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "ошибка обновления сохранённого состояния XLSX: "+err.Error())
			return
		}
	}

	tmpPath := s.wb.FilePath + ".tmp"
	if err := os.WriteFile(tmpPath, outBytes, 0o644); err != nil {
		writeError(w, http.StatusInternalServerError, "ошибка записи файла (возможно, файл открыт в Excel): "+err.Error())
		return
	}
	if err := os.Rename(tmpPath, s.wb.FilePath); err != nil {
		_ = os.Remove(tmpPath)
		if err2 := os.WriteFile(s.wb.FilePath, outBytes, 0o644); err2 != nil {
			writeError(w, http.StatusInternalServerError, "не удалось перезаписать файл (закройте его в Excel): "+err2.Error())
			return
		}
	}
	s.rawXLSX = outBytes
	if savedSnapshot != nil { s.lastSavedAt = savedSnapshot.SavedAt }

	writeJSON(w, http.StatusOK, map[string]any{
		"saved":     true,
		"filePath":  s.wb.FilePath,
		"updatedAt": time.Now().Format("15:04:05"),
		"units":     exportRep.TotalOrderUnits,
		"items":     exportRep.OrderItemsCount,
	})
}

func (s *AppServer) handleExportFilledXLSX(w http.ResponseWriter, r *http.Request) {
	s.touchHeartbeat()
	s.mu.RLock()
	wb := s.wb
	raw := s.rawXLSX
	rep := s.reportForExportLocked()
	params := s.params
	var savedSnapshot *model.SavedDatabaseSnapshot
	if s.savedDBName != "" {
		now := time.Now()
		savedSnapshot = s.savedDatabaseSnapshotLocked(s.savedDBName, resolveWarehouseLabel(s.wb, s.uiState), now)
	}
	s.mu.RUnlock()

	if wb == nil || rep == nil || len(raw) == 0 {
		writeError(w, http.StatusBadRequest, "нет загруженной ведомости")
		return
	}

	orders := forecast.ExtractOrdersMap(rep)
	outBytes, err := xlsx.WriteOrderColumnLossless(
		raw,
		wb.HeaderRow,
		wb.OrderCol,
		params.ColumnHeader,
		orders,
		params.WriteZeroValues,
	)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "ошибка генерации файла: "+err.Error())
		return
	}
	if savedSnapshot != nil {
		outBytes, err = xlsx.BuildSavedDatabaseXLSX(outBytes, wb.HeaderRow, wb.OrderCol, params.ColumnHeader, orders, params.WriteZeroValues, savedSnapshot)
		if err != nil { writeError(w, http.StatusInternalServerError, "ошибка обновления сохранённого состояния XLSX: "+err.Error()); return }
	}

	base := strings.TrimSuffix(filepath.Base(wb.FileName), filepath.Ext(wb.FileName))
	dlName := fmt.Sprintf("%s — К закупкам (%s).xlsx", base, rep.EffectiveStartDate)
	sendXLSXAttachment(w, dlName, outBytes)
}

func (s *AppServer) handleExportOrdersXLSX(w http.ResponseWriter, r *http.Request) {
	s.touchHeartbeat()
	s.mu.RLock()
	rep := s.reportForExportLocked()
	s.mu.RUnlock()

	if rep == nil {
		writeError(w, http.StatusBadRequest, "нет данных расчёта")
		return
	}
	filterWarehouse := strings.TrimSpace(r.URL.Query().Get("warehouse"))
	filterSupplier := strings.TrimSpace(r.URL.Query().Get("supplier"))

	outBytes, err := xlsx.GenerateSupplierOrdersXLSX(rep, filterWarehouse, filterSupplier)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "ошибка генерации отчёта поставщикам: "+err.Error())
		return
	}

	suffix := "выбранные поставщики"
	if filterSupplier != "" {
		suffix = sanitizeFilePart(filterSupplier)
	} else if filterWarehouse != "" {
		suffix = sanitizeFilePart(filterWarehouse)
	}
	dlName := fmt.Sprintf("Заявки поставщикам — %s (%s).xlsx", suffix, rep.EffectiveStartDate)
	sendXLSXAttachment(w, dlName, outBytes)
}

func (s *AppServer) handleExportSingleSupplierOrderXLSX(w http.ResponseWriter, r *http.Request) {
	s.touchHeartbeat()
	filterWarehouse := strings.TrimSpace(r.URL.Query().Get("warehouse"))
	filterSupplier := strings.TrimSpace(r.URL.Query().Get("supplier"))

	s.mu.RLock()
	selActive := s.supplierSelectionActive
	supAllowed := true
	if selActive && filterSupplier != "" {
		supAllowed = s.selectedSuppliers[filterSupplier]
	}
	rep := s.reportForExportLocked()
	s.mu.RUnlock()

	if rep == nil {
		writeError(w, http.StatusBadRequest, "нет данных расчёта")
		return
	}
	if !supAllowed {
		writeError(w, http.StatusBadRequest, "поставщик не отмечен галочкой для формирования заказа")
		return
	}

	// An explicit warehouse parameter is exact, including the unnamed warehouse.
	// Never interpret warehouse= as permission to include every warehouse.
	if r.URL.Query().Has("warehouse") {
		scoped := *rep
		scoped.Items = make([]model.CalculatedItem, 0)
		for _, it := range rep.Items {
			if it.Warehouse == filterWarehouse {
				scoped.Items = append(scoped.Items, it)
			}
		}
		rep = &scoped
	}

	whForName := filterWarehouse
	if whForName == "" {
		var whList []string
		seenWh := make(map[string]bool)
		for _, it := range rep.Items {
			if it.FinalOrderQty <= 0 {
				continue
			}
			supName := strings.TrimSpace(it.Supplier)
			if filterSupplier != "" && supName != filterSupplier && !(filterSupplier == "(Поставщик не указан)" && supName == "") {
				continue
			}
			if it.Warehouse != "" && !seenWh[it.Warehouse] {
				seenWh[it.Warehouse] = true
				whList = append(whList, it.Warehouse)
			}
		}
		whForName = strings.Join(whList, " + ")
	}

	outBytes, err := xlsx.GenerateSingleSupplierOrderXLSXEx(rep, filterWarehouse, filterSupplier, r.URL.Query().Get("extended") == "1")
	if err != nil {
		writeError(w, http.StatusInternalServerError, "ошибка генерации заказа поставщику: "+err.Error())
		return
	}

	dlName := xlsx.FormatSupplierOrderFilename(whForName, filterSupplier, time.Now())
	sendXLSXAttachment(w, dlName, outBytes)
}

func (s *AppServer) handleExportStaryoXLSX(w http.ResponseWriter, r *http.Request) {
	s.touchHeartbeat()

	var requestedRows []int
	ct := r.Header.Get("Content-Type")
	if r.Method == http.MethodPost && strings.Contains(ct, "application/json") {
		var payload struct {
			ExcelRows []int `json:"excelRows"`
		}
		if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
			writeError(w, http.StatusBadRequest, "некорректный список строк: "+err.Error())
			return
		}
		requestedRows = payload.ExcelRows
	} else {
		_ = r.ParseForm()
		rawRows := strings.TrimSpace(r.FormValue("rows"))
		if rawRows != "" {
			for _, part := range strings.Split(rawRows, ",") {
				n, err := strconv.Atoi(strings.TrimSpace(part))
				if err == nil && n > 0 {
					requestedRows = append(requestedRows, n)
				}
			}
		}
	}

	if len(requestedRows) == 0 {
		writeError(w, http.StatusBadRequest, "не отмечено галочкой ни одной строки в столбце «+»")
		return
	}

	s.mu.RLock()
	rep := s.report
	s.mu.RUnlock()

	if rep == nil {
		writeError(w, http.StatusBadRequest, "нет загруженной ведомости")
		return
	}

	byExcelRow := make(map[int]model.CalculatedItem, len(rep.Items))
	for _, it := range rep.Items {
		byExcelRow[it.ExcelRow] = it
	}

	seen := make(map[int]bool, len(requestedRows))
	marked := make([]model.CalculatedItem, 0, len(requestedRows))
	for _, rNum := range requestedRows {
		if seen[rNum] {
			continue
		}
		if it, ok := byExcelRow[rNum]; ok {
			seen[rNum] = true
			marked = append(marked, it)
		}
	}
	if len(marked) == 0 {
		writeError(w, http.StatusBadRequest, "выбранные строки с «+» не найдены в текущей ведомости")
		return
	}

	outBytes, err := xlsx.GenerateStaryoExportXLSX(marked)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "ошибка формирования файла Старьё: "+err.Error())
		return
	}

	dlName := fmt.Sprintf("Старьё — %s.xlsx", time.Now().Format("02.01.2006"))
	sendXLSXAttachment(w, dlName, outBytes)
}

func (s *AppServer) handleClientDetach(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, 405, "требуется POST")
		return
	}
	s.hbMu.Lock()
	s.clientDetachedAt = time.Now()
	s.hbMu.Unlock()
	w.WriteHeader(http.StatusNoContent)
}

func (s *AppServer) handleHeartbeat(w http.ResponseWriter, r *http.Request) {
	s.touchHeartbeat()
	w.WriteHeader(http.StatusNoContent)
}

func (s *AppServer) handleShutdown(w http.ResponseWriter, r *http.Request) {
	if !s.desktopMode {
		writeJSON(w, http.StatusOK, map[string]any{"ignored": true, "reason": "server mode"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"shuttingDown": true})
	go func() {
		time.Sleep(150 * time.Millisecond)
		s.triggerShutdown()
	}()
}

func (s *AppServer) touchHeartbeat() {
	s.hbMu.Lock()
	s.hasSeenClient = true
	s.lastBeat = time.Now()
	s.clientDetachedAt = time.Time{}
	s.hbMu.Unlock()
}

func sendXLSXAttachment(w http.ResponseWriter, fileName string, data []byte) {
	encoded := url.PathEscape(fileName)
	w.Header().Set("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
	w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="zakupki.xlsx"; filename*=UTF-8''%s`, encoded))
	w.Header().Set("Content-Length", fmt.Sprintf("%d", len(data)))
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(data)
}

func sanitizeFilePart(s string) string {
	replacer := strings.NewReplacer(`"`, "", `'`, "", `/`, "_", `\`, "_", `:`, "-", `*`, "", `?`, "", `<`, "", `>`, "", `|`, "")
	out := strings.TrimSpace(replacer.Replace(s))
	if len([]rune(out)) > 40 {
		out = string([]rune(out)[:40])
	}
	return out
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func writeJSONForRequest(w http.ResponseWriter, r *http.Request, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0")
	if r != nil && strings.Contains(r.Header.Get("Accept-Encoding"), "gzip") {
		w.Header().Set("Content-Encoding", "gzip")
		w.Header().Add("Vary", "Accept-Encoding")
		w.WriteHeader(status)
		gw := gzipWriterPool.Get().(*gzip.Writer)
		gw.Reset(w)
		_ = json.NewEncoder(gw).Encode(payload)
		_ = gw.Close()
		gw.Reset(io.Discard)
		gzipWriterPool.Put(gw)
		return
	}
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func writeError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]any{"error": msg})
}

func withPermissiveHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Access-Control-Allow-Origin", "*")
		w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
		w.Header().Set("Access-Control-Allow-Headers", "Content-Type")
		w.Header().Set("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0")
		w.Header().Set("Pragma", "no-cache")
		w.Header().Set("Expires", "0")
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(w, r)
	})
}
