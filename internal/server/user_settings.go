package server

import (
	"encoding/base64"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strings"

	"github.com/slchumak75-sketch/Ostatki-2/internal/model"
)

// Батч-70: пользовательские настройки путей сохранения и почты.
// Хранятся отдельным JSON в каталоге конфигурации программы
// (в тестах — внутри SetSaveDir), отдельно от свойств номенклатуры:
// смена папки ведомостей не должна переносить свойства и эталон.

type mailSettings struct {
	Host     string `json:"host"`
	Port     int    `json:"port"`
	Username string `json:"username"`
	Password string `json:"password"`
	From     string `json:"from"`
	UseTLS   bool   `json:"useTLS"`
	// Б84: два адреса, куда автоматически уходят копии каждого заказа,
	// отправленного кнопкой «Почта» (расширенный формат с итогом).
	Copy1 string `json:"copy1"`
	Copy2 string `json:"copy2"`
}

type userSettings struct {
	WorkbookDir       string              `json:"workbookDir,omitempty"`
	EtalonDir         string              `json:"etalonDir,omitempty"`
	JournalDir        string              `json:"journalDir,omitempty"` // Папка для сохранения журнала заявок
	Mail              mailSettings        `json:"mail"`
	SupplierEmails    map[string][]string `json:"supplierEmails,omitempty"`
	LastSupplierEmail map[string]string   `json:"lastSupplierEmail,omitempty"`
	// Б77: параметры «Конфигурации» (режим планирования) — каждое
	// изменение сохраняется автоматически и восстанавливается
	// при следующем запуске/загрузке ведомости.
	Params *model.ForecastParams `json:"params,omitempty"`
	// Б78: пометки «Отправлено» по заказам поставщикам (ключ —
	// поставщик|склад), с отпечатком отправленного заказа.
	OrderMailSent map[string]orderMailSentMark `json:"orderMailSent,omitempty"`
}

// persistConfigParams записывает параметры планирования в настройки
// пользователя (вызывается при каждом изменении «Конфигурации»).
func (s *AppServer) persistConfigParams(p model.ForecastParams) {
	s.settingsMu.Lock()
	defer s.settingsMu.Unlock()
	s.loadUserSettingsLocked()
	cp := p
	s.settings.Params = &cp
	s.persistUserSettingsLocked()
}

// configParams возвращает автоматически сохранённую конфигурацию или nil.
func (s *AppServer) configParams() *model.ForecastParams {
	s.settingsMu.Lock()
	defer s.settingsMu.Unlock()
	s.loadUserSettingsLocked()
	if s.settings.Params == nil {
		return nil
	}
	cp := *s.settings.Params
	return &cp
}

func (s *AppServer) userSettingsPath() string {
	if s.customSaveDir != "" {
		return filepath.Join(s.customSaveDir, "user-settings.json")
	}
	dir, err := os.UserConfigDir()
	if err != nil {
		return ""
	}
	return filepath.Join(dir, "Ostatki2", "user-settings.json")
}

// Вызывается только при удержанном settingsMu.
func (s *AppServer) loadUserSettingsLocked() {
	if s.settingsLoaded {
		return
	}
	s.settingsLoaded = true
	path := s.userSettingsPath()
	if path == "" {
		return
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return
	}
	var loaded userSettings
	if json.Unmarshal(raw, &loaded) == nil {
		s.settings = loaded
	}
}

// Вызывается только при удержанном settingsMu.
func (s *AppServer) persistUserSettingsLocked() {
	path := s.userSettingsPath()
	if path == "" {
		return
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return
	}
	raw, err := json.MarshalIndent(s.settings, "", "  ")
	if err != nil {
		return
	}
	_ = os.WriteFile(path, raw, 0o600)
}

func (s *AppServer) workbookDirSetting() string {
	s.settingsMu.Lock()
	defer s.settingsMu.Unlock()
	s.loadUserSettingsLocked()
	return strings.TrimSpace(s.settings.WorkbookDir)
}

func (s *AppServer) etalonDirSetting() string {
	s.settingsMu.Lock()
	defer s.settingsMu.Unlock()
	s.loadUserSettingsLocked()
	return strings.TrimSpace(s.settings.EtalonDir)
}

func (s *AppServer) journalDirSetting() string {
	s.settingsMu.Lock()
	defer s.settingsMu.Unlock()
	s.loadUserSettingsLocked()
	return strings.TrimSpace(s.settings.JournalDir)
}

func supplierEmailKey(supplier, warehouse string) string {
	return strings.TrimSpace(supplier) + "|" + strings.TrimSpace(warehouse)
}

func (s *AppServer) handleSavePaths(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		workbook := s.SaveDir()
		etalon := s.etalonDirSetting()
		if etalon == "" {
			s.mu.RLock()
			dir, err := s.outputDirLocked("Эталон")
			s.mu.RUnlock()
			if err == nil {
				etalon = dir
			}
		}
		journal := s.journalDirSetting()
		writeJSON(w, 200, map[string]any{
			"workbookDir":    workbook,
			"etalonDir":      etalon,
			"journalDir":     journal,
			"workbookCustom": s.workbookDirSetting() != "",
			"etalonCustom":   s.etalonDirSetting() != "",
			"journalCustom":  s.journalDirSetting() != "",
		})
	case http.MethodPost:
		var req struct {
			WorkbookDir string `json:"workbookDir"`
			EtalonDir   string `json:"etalonDir"`
			JournalDir  string `json:"journalDir"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10)).Decode(&req); err != nil {
			writeError(w, 400, "некорректный запрос путей сохранения")
			return
		}
		for _, dir := range []string{strings.TrimSpace(req.WorkbookDir), strings.TrimSpace(req.EtalonDir), strings.TrimSpace(req.JournalDir)} {
			if dir == "" {
				continue
			}
			if !filepath.IsAbs(dir) {
				writeError(w, 400, "Путь должен быть полным (с диском): "+dir)
				return
			}
			if err := os.MkdirAll(dir, 0o755); err != nil || !isWritableDir(dir) {
				writeError(w, 400, "Папка недоступна для записи: "+dir)
				return
			}
		}
		s.settingsMu.Lock()
		s.loadUserSettingsLocked()
		s.settings.WorkbookDir = strings.TrimSpace(req.WorkbookDir)
		s.settings.EtalonDir = strings.TrimSpace(req.EtalonDir)
		s.settings.JournalDir = strings.TrimSpace(req.JournalDir)
		s.persistUserSettingsLocked()
		s.settingsMu.Unlock()
		writeJSON(w, 200, map[string]any{"workbookDir": s.SaveDir(), "etalonDir": s.etalonDirSetting(), "journalDir": s.journalDirSetting(), "saved": true})
	default:
		writeError(w, 405, "требуется GET или POST")
	}
}

func (s *AppServer) handleMailSettings(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		s.settingsMu.Lock()
		s.loadUserSettingsLocked()
		mail := s.settings.Mail
		s.settingsMu.Unlock()
		writeJSON(w, 200, map[string]any{
			"host": mail.Host, "port": mail.Port, "username": mail.Username,
			"from": mail.From, "useTLS": mail.UseTLS,
			"copy1": mail.Copy1, "copy2": mail.Copy2,
			"hasPassword": mail.Password != "",
			"configured":  strings.TrimSpace(mail.Host) != "" && strings.TrimSpace(mail.Username) != "",
		})
	case http.MethodPost:
		var req mailSettings
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10)).Decode(&req); err != nil {
			writeError(w, 400, "некорректные настройки почты")
			return
		}
		s.settingsMu.Lock()
		s.loadUserSettingsLocked()
		password := s.settings.Mail.Password
		if strings.TrimSpace(req.Password) != "" {
			password = req.Password
		}
		s.settings.Mail = mailSettings{
			Host: normalizeSMTPHost(req.Host), Port: req.Port,
			Username: strings.TrimSpace(req.Username), Password: password,
			From: strings.TrimSpace(req.From), UseTLS: req.UseTLS,
			Copy1: strings.TrimSpace(req.Copy1), Copy2: strings.TrimSpace(req.Copy2),
		}
		s.persistUserSettingsLocked()
		s.settingsMu.Unlock()
		writeJSON(w, 200, map[string]any{"saved": true})
	default:
		writeError(w, 405, "требуется GET или POST")
	}
}

// handleSaveAllSettings (батч-84): кнопка «Сохранить настройки» — одним
// нажатием фиксирует на диске ВСЁ, что настраивается вручную:
// параметры «Конфигурации», почта (включая адреса копий), папки сохранения
// (ведомость, эталон, журнал), данные журнала заявок.
func (s *AppServer) handleSaveAllSettings(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, 405, "требуется POST")
		return
	}
	var req struct {
		Params      *model.ForecastParams           `json:"params,omitempty"`
		Mail        mailSettings                    `json:"mail,omitempty"`
		WorkbookDir string                          `json:"workbookDir,omitempty"`
		EtalonDir   string                          `json:"etalonDir,omitempty"`
		JournalDir  string                          `json:"journalDir,omitempty"`
		OrderJournal map[int]model.OrderJournalEntry `json:"orderJournal,omitempty"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&req); err != nil {
		writeError(w, 400, "некорректный запрос сохранения настроек")
		return
	}

	s.mu.RLock()
	params := s.params
	s.mu.RUnlock()

	s.settingsMu.Lock()
	s.loadUserSettingsLocked()

	// Параметры конфигурации
	if req.Params != nil {
		cp := *req.Params
		s.settings.Params = &cp
	} else {
		// оставить текущие параметры сервера, если клиент не прислал новые
		cp := params
		s.settings.Params = &cp
	}

	// Почта (обновляем только если переданы непустые значения)
	if req.Mail.Host != "" || req.Mail.Username != "" || req.Mail.From != "" {
		s.settings.Mail = req.Mail
	}

	// Папки сохранения (обновляем только непустые)
	if strings.TrimSpace(req.WorkbookDir) != "" {
		s.settings.WorkbookDir = strings.TrimSpace(req.WorkbookDir)
	}
	if strings.TrimSpace(req.EtalonDir) != "" {
		s.settings.EtalonDir = strings.TrimSpace(req.EtalonDir)
	}
	if strings.TrimSpace(req.JournalDir) != "" {
		s.settings.JournalDir = strings.TrimSpace(req.JournalDir)
	}

	journalDir := s.settings.JournalDir
	s.persistUserSettingsLocked()
	s.settingsMu.Unlock()

	// Сохраняем журнал заявок в его папку, если передан и задана папка
	if len(req.OrderJournal) > 0 && journalDir != "" {
		if err := os.MkdirAll(journalDir, 0o755); err != nil {
			writeError(w, 500, "Не удалось создать папку журнала: "+err.Error())
			return
		}
		path := filepath.Join(journalDir, "order-journal.json")
		raw, err := json.MarshalIndent(map[string]any{"orderJournal": req.OrderJournal}, "", "  ")
		if err != nil {
			writeError(w, 500, "Ошибка формирования журнала: "+err.Error())
			return
		}
		if err := os.WriteFile(path, raw, 0o600); err != nil {
			writeError(w, 500, "Не удалось записать журнал: "+err.Error())
			return
		}
	}

	writeJSON(w, 200, map[string]any{"saved": true})
}

// handleLoadAllSettings загружает ВСЕ настройки программы:
// параметры конфигурации, почту, папки сохранения и журнал заявок.
func (s *AppServer) handleLoadAllSettings(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodPost {
		writeError(w, 405, "требуется GET или POST")
		return
	}
	s.settingsMu.Lock()
	s.loadUserSettingsLocked()

	result := map[string]any{
		"params":       s.settings.Params,
		"mail":         s.settings.Mail,
		"workbookDir":  s.settings.WorkbookDir,
		"etalonDir":    s.settings.EtalonDir,
		"journalDir":   s.settings.JournalDir,
	}

	// Пытаемся загрузить журнал из папки, если задана
	journalDir := strings.TrimSpace(s.settings.JournalDir)
	if journalDir != "" {
		path := filepath.Join(journalDir, "order-journal.json")
		raw, err := os.ReadFile(path)
		if err == nil {
			var data struct {
				OrderJournal map[int]model.OrderJournalEntry `json:"orderJournal"`
			}
			if err := json.Unmarshal(raw, &data); err == nil {
				result["orderJournal"] = data.OrderJournal
				result["journalFound"] = true
			}
		}
	}
	s.settingsMu.Unlock()

	writeJSON(w, 200, result)
}

// handleSaveJournal сохраняет журнал заявок (orderJournal) в JSON-файл
// в папке, указанной в настройках путей сохранения (JournalDir).
func (s *AppServer) handleSaveJournal(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, 405, "требуется POST")
		return
	}
	var req struct {
		OrderJournal map[int]model.OrderJournalEntry `json:"orderJournal"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&req); err != nil {
		writeError(w, 400, "некорректный запрос сохранения журнала")
		return
	}
	s.settingsMu.Lock()
	s.loadUserSettingsLocked()
	journalDir := strings.TrimSpace(s.settings.JournalDir)
	s.settingsMu.Unlock()
	if journalDir == "" {
		writeError(w, 400, "Папка журнала не задана. Укажите её в «Пути сохранения».")
		return
	}
	if err := os.MkdirAll(journalDir, 0o755); err != nil {
		writeError(w, 500, "Не удалось создать папку журнала: "+err.Error())
		return
	}
	path := filepath.Join(journalDir, "order-journal.json")
	raw, err := json.MarshalIndent(map[string]any{"orderJournal": req.OrderJournal}, "", "  ")
	if err != nil {
		writeError(w, 500, "Ошибка формирования журнала: "+err.Error())
		return
	}
	if err := os.WriteFile(path, raw, 0o600); err != nil {
		writeError(w, 500, "Не удалось записать журнал: "+err.Error())
		return
	}
	writeJSON(w, 200, map[string]any{"saved": true, "path": path})
}

// handleLoadJournal загружает журнал заявок из JSON-файла в папке,
// указанной в настройках путей сохранения (JournalDir).
func (s *AppServer) handleLoadJournal(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodPost {
		writeError(w, 405, "требуется GET или POST")
		return
	}
	s.settingsMu.Lock()
	s.loadUserSettingsLocked()
	journalDir := strings.TrimSpace(s.settings.JournalDir)
	s.settingsMu.Unlock()
	if journalDir == "" {
		writeJSON(w, 200, map[string]any{"orderJournal": nil, "found": false})
		return
	}
	path := filepath.Join(journalDir, "order-journal.json")
	raw, err := os.ReadFile(path)
	if err != nil {
		writeJSON(w, 200, map[string]any{"orderJournal": nil, "found": false})
		return
	}
	var data struct {
		OrderJournal map[int]model.OrderJournalEntry `json:"orderJournal"`
	}
	if err := json.Unmarshal(raw, &data); err != nil {
		writeError(w, 400, "файл журнала повреждён: "+err.Error())
		return
	}
	writeJSON(w, 200, map[string]any{"orderJournal": data.OrderJournal, "found": true, "path": path})
}

func (s *AppServer) handleSupplierEmails(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeError(w, 405, "требуется GET")
		return
	}
	key := supplierEmailKey(r.URL.Query().Get("supplier"), r.URL.Query().Get("warehouse"))
	s.settingsMu.Lock()
	s.loadUserSettingsLocked()
	emails := append([]string{}, s.settings.SupplierEmails[key]...)
	last := s.settings.LastSupplierEmail[key]
	s.settingsMu.Unlock()
	writeJSON(w, 200, map[string]any{"emails": emails, "last": last})
}

// Батч-71: известные почтовые службы — голый домен («mail.ru») сам по
// себе не SMTP-сервер; подставляем правильный адрес автоматически.
var knownSMTPHosts = map[string]string{
	"mail.ru":    "smtp.mail.ru",
	"bk.ru":      "smtp.mail.ru",
	"inbox.ru":   "smtp.mail.ru",
	"list.ru":    "smtp.mail.ru",
	"yandex.ru":  "smtp.yandex.ru",
	"ya.ru":      "smtp.yandex.ru",
	"gmail.com":  "smtp.gmail.com",
	"outlook.com": "smtp.office365.com",
	"hotmail.com": "smtp.office365.com",
	"rambler.ru": "smtp.rambler.ru",
}

func normalizeSMTPHost(host string) string {
	h := strings.ToLower(strings.TrimSpace(host))
	if mapped, ok := knownSMTPHosts[h]; ok {
		return mapped
	}
	return strings.TrimSpace(host)
}

func (s *AppServer) handlePickFolder(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, 405, "требуется POST")
		return
	}
	if !s.desktopMode {
		writeError(w, 400, "Выбор папки окном доступен в настольной программе")
		return
	}
	var req struct {
		Title string `json:"title"`
	}
	_ = json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10)).Decode(&req)
	title := strings.TrimSpace(req.Title)
	if title == "" {
		title = "Выберите папку"
	}
	raw, err := pickFolderDialog(title)
	if err != nil {
		writeError(w, 500, "Не удалось открыть окно выбора папки: "+err.Error())
		return
	}
	path := strings.TrimSpace(raw)
	if decoded, derr := decodePickedFolderPath(raw); derr == nil && decoded != "" {
		path = decoded
	}
	// Б72: выбранная папка обязана существовать — иначе путь «битый».
	if path != "" {
		if info, serr := os.Stat(path); serr != nil || !info.IsDir() {
			writeError(w, 500, "Выбранная папка не найдена на компьютере: "+path)
			return
		}
	}
	writeJSON(w, 200, map[string]any{"path": path, "cancelled": path == ""})
}

// Батч-71: проверка почты — тестовое письмо самому себе с понятной ошибкой.
func (s *AppServer) handleMailTest(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, 405, "требуется POST")
		return
	}
	s.settingsMu.Lock()
	s.loadUserSettingsLocked()
	cfg := s.settings.Mail
	s.settingsMu.Unlock()
	if strings.TrimSpace(cfg.Host) == "" {
		writeError(w, 400, "Сначала укажите почтовый сервер в «Настройка почты»")
		return
	}
	from := strings.TrimSpace(cfg.From)
	if from == "" {
		from = strings.TrimSpace(cfg.Username)
	}
	var req struct {
		To string `json:"to"`
	}
	_ = json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10)).Decode(&req)
	to := strings.TrimSpace(req.To)
	if to == "" {
		to = from
	}
	if !strings.Contains(to, "@") {
		writeError(w, 400, "Не указан адрес для тестового письма")
		return
	}
	msg, err := buildOrderMailMessage(from, to, "Проверка почты — программа «Заказ»", "Здравствуйте!\n\nЭто тестовое письмо: отправка заказов по почте из программы «Заказ» настроена правильно.\nНастраивать больше ничего не нужно.", "Проверка.txt", []byte("Проверка вложения: заказы будут приходить файлами Excel, как этот текстовый файл."))
	if err != nil {
		writeError(w, 500, "не удалось собрать письмо: "+err.Error())
		return
	}
	if err := sendMailSMTP(cfg, from, to, msg); err != nil {
		writeError(w, 502, err.Error())
		return
	}
	writeJSON(w, 200, map[string]any{"sent": true, "to": to})
}

// Батч-72: декодирование пути из окна выбора папки (base64/UTF-8).
func decodePickedFolderPath(raw string) (string, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return "", nil
	}
	b, err := base64.StdEncoding.DecodeString(raw)
	if err != nil {
		return "", err
	}
	return string(b), nil
}

// Батч-73: удаление ненужного адреса из списка получателей поставщика.
func (s *AppServer) handleSupplierEmailRemove(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, 405, "требуется POST")
		return
	}
	var req struct {
		Supplier  string `json:"supplier"`
		Warehouse string `json:"warehouse"`
		Email     string `json:"email"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10)).Decode(&req); err != nil {
		writeError(w, 400, "некорректный запрос удаления адреса")
		return
	}
	key := supplierEmailKey(req.Supplier, req.Warehouse)
	s.settingsMu.Lock()
	s.loadUserSettingsLocked()
	kept := make([]string, 0, len(s.settings.SupplierEmails[key]))
	for _, existing := range s.settings.SupplierEmails[key] {
		if !strings.EqualFold(existing, strings.TrimSpace(req.Email)) {
			kept = append(kept, existing)
		}
	}
	if s.settings.SupplierEmails == nil {
		s.settings.SupplierEmails = map[string][]string{}
	}
	s.settings.SupplierEmails[key] = kept
	if strings.EqualFold(s.settings.LastSupplierEmail[key], strings.TrimSpace(req.Email)) {
		delete(s.settings.LastSupplierEmail, key)
	}
	s.persistUserSettingsLocked()
	emails := append([]string{}, kept...)
	last := s.settings.LastSupplierEmail[key]
	s.settingsMu.Unlock()
	writeJSON(w, 200, map[string]any{"emails": emails, "last": last})
}
