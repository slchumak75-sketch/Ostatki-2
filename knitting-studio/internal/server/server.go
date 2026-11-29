package server

import (
	"embed"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"
)

// AppVersion задаёт версию приложения (может переопределяться через -ldflags).
var AppVersion = "1.0.0"

//go:embed all:web
var webAssets embed.FS

var safeIDRe = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,64}$`)

// ProjectMeta содержит краткие метаданные сохранённой схемы для списка проектов.
type ProjectMeta struct {
	ID         string `json:"id"`
	Title      string `json:"title"`
	Width      int    `json:"width"`
	Height     int    `json:"height"`
	ColorCount int    `json:"colorCount"`
	UpdatedAt  string `json:"updatedAt"`
	Preview    string `json:"preview,omitempty"`
}

// ProjectPayload описывает сохраняемый JSON-проект схемы вязания.
type ProjectPayload struct {
	ID         string          `json:"id"`
	Title      string          `json:"title"`
	Width      int             `json:"width"`
	Height     int             `json:"height"`
	ColorCount int             `json:"colorCount"`
	UpdatedAt  string          `json:"updatedAt"`
	Preview    string          `json:"preview,omitempty"`
	Data       json.RawMessage `json:"data"`
}

// App инкапсулирует HTTP-сервер и файловое хранилище проектов «Вязального Конструктора».
type App struct {
	desktopMode bool
	dataDir     string
	mu          sync.RWMutex
	shutdownCh  chan struct{}
	shutOnce    sync.Once
}

// DefaultDataDir возвращает стандартный каталог хранения проектов в профиле пользователя.
func DefaultDataDir() string {
	if cfgDir, err := os.UserConfigDir(); err == nil && cfgDir != "" {
		return filepath.Join(cfgDir, "KnittingStudio", "projects")
	}
	home, _ := os.UserHomeDir()
	return filepath.Join(home, ".knitting-studio", "projects")
}

// New создаёт экземпляр сервера приложения. Если dataDir пуст, используется DefaultDataDir().
func New(desktopMode bool, dataDir string) *App {
	if strings.TrimSpace(dataDir) == "" {
		dataDir = DefaultDataDir()
	}
	_ = os.MkdirAll(dataDir, 0o755)
	return &App{
		desktopMode: desktopMode,
		dataDir:     dataDir,
		shutdownCh:  make(chan struct{}),
	}
}

// ShutdownChan возвращает канал сигнала завершения работы в десктоп-режиме.
func (a *App) ShutdownChan() <-chan struct{} {
	return a.shutdownCh
}

// TriggerShutdown инициирует корректное завершение сервера.
func (a *App) TriggerShutdown() {
	a.shutOnce.Do(func() {
		close(a.shutdownCh)
	})
}

// Handler возвращает настроенный http.Handler для API и встроенного веб-интерфейса.
func (a *App) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/api/health", a.handleHealth)
	mux.HandleFunc("/api/projects", a.handleProjects)
	mux.HandleFunc("/api/projects/", a.handleProjectByID)
	mux.HandleFunc("/api/shutdown", a.handleShutdown)

	sub, err := fs.Sub(webAssets, "web")
	if err != nil {
		panic(err)
	}
	fileServer := http.FileServer(http.FS(sub))
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/" || strings.HasSuffix(r.URL.Path, ".html") {
			w.Header().Set("Cache-Control", "no-store")
		}
		fileServer.ServeHTTP(w, r)
	})
	return mux
}

func (a *App) handleHealth(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSONError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"status":      "ok",
		"app":         "KnittingStudio",
		"version":     AppVersion,
		"desktopMode": a.desktopMode,
	})
}

func (a *App) handleShutdown(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSONError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"closing": true})
	if a.desktopMode {
		go func() {
			time.Sleep(150 * time.Millisecond)
			a.TriggerShutdown()
		}()
	}
}

func (a *App) handleProjects(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		items, err := a.listProjects()
		if err != nil {
			writeJSONError(w, http.StatusInternalServerError, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"projects": items})
	case http.MethodPost:
		body, err := io.ReadAll(io.LimitReader(r.Body, 25<<20))
		if err != nil {
			writeJSONError(w, http.StatusBadRequest, "failed to read body")
			return
		}
		var payload ProjectPayload
		if err := json.Unmarshal(body, &payload); err != nil {
			writeJSONError(w, http.StatusBadRequest, "invalid json: "+err.Error())
			return
		}
		saved, err := a.saveProject(payload)
		if err != nil {
			writeJSONError(w, http.StatusBadRequest, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, saved)
	default:
		writeJSONError(w, http.StatusMethodNotAllowed, "method not allowed")
	}
}

func (a *App) handleProjectByID(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimPrefix(r.URL.Path, "/api/projects/")
	id = strings.TrimSuffix(id, "/")
	if !safeIDRe.MatchString(id) {
		writeJSONError(w, http.StatusBadRequest, "invalid project id")
		return
	}

	switch r.Method {
	case http.MethodGet:
		raw, err := a.loadProject(id)
		if errors.Is(err, os.ErrNotExist) {
			writeJSONError(w, http.StatusNotFound, "project not found")
			return
		}
		if err != nil {
			writeJSONError(w, http.StatusInternalServerError, err.Error())
			return
		}
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(raw)
	case http.MethodDelete:
		err := a.deleteProject(id)
		if errors.Is(err, os.ErrNotExist) {
			writeJSONError(w, http.StatusNotFound, "project not found")
			return
		}
		if err != nil {
			writeJSONError(w, http.StatusInternalServerError, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"deleted": id})
	default:
		writeJSONError(w, http.StatusMethodNotAllowed, "method not allowed")
	}
}

func (a *App) listProjects() ([]ProjectMeta, error) {
	a.mu.RLock()
	defer a.mu.RUnlock()

	entries, err := os.ReadDir(a.dataDir)
	if err != nil {
		return nil, err
	}
	var out []ProjectMeta
	for _, ent := range entries {
		if ent.IsDir() || !strings.HasSuffix(ent.Name(), ".knitproj.json") {
			continue
		}
		raw, err := os.ReadFile(filepath.Join(a.dataDir, ent.Name()))
		if err != nil {
			continue
		}
		var meta ProjectMeta
		if json.Unmarshal(raw, &meta) != nil {
			continue
		}
		if meta.ID == "" {
			meta.ID = strings.TrimSuffix(ent.Name(), ".knitproj.json")
		}
		out = append(out, meta)
	}
	sort.Slice(out, func(i, j int) bool {
		return out[i].UpdatedAt > out[j].UpdatedAt
	})
	return out, nil
}

func (a *App) saveProject(p ProjectPayload) (ProjectMeta, error) {
	if strings.TrimSpace(p.ID) == "" {
		p.ID = "proj-" + time.Now().UTC().Format("20060102-150405")
	}
	if !safeIDRe.MatchString(p.ID) {
		return ProjectMeta{}, errors.New("project id must contain only letters, digits, '-' or '_'")
	}
	if strings.TrimSpace(p.Title) == "" {
		p.Title = "Без названия"
	}
	p.UpdatedAt = time.Now().UTC().Format(time.RFC3339)

	encoded, err := json.MarshalIndent(p, "", "  ")
	if err != nil {
		return ProjectMeta{}, err
	}

	a.mu.Lock()
	defer a.mu.Unlock()
	if err := os.MkdirAll(a.dataDir, 0o755); err != nil {
		return ProjectMeta{}, err
	}
	dst := filepath.Join(a.dataDir, p.ID+".knitproj.json")
	if err := os.WriteFile(dst, encoded, 0o644); err != nil {
		return ProjectMeta{}, err
	}

	return ProjectMeta{
		ID:         p.ID,
		Title:      p.Title,
		Width:      p.Width,
		Height:     p.Height,
		ColorCount: p.ColorCount,
		UpdatedAt:  p.UpdatedAt,
		Preview:    p.Preview,
	}, nil
}

func (a *App) loadProject(id string) ([]byte, error) {
	a.mu.RLock()
	defer a.mu.RUnlock()
	return os.ReadFile(filepath.Join(a.dataDir, id+".knitproj.json"))
}

func (a *App) deleteProject(id string) error {
	a.mu.Lock()
	defer a.mu.Unlock()
	return os.Remove(filepath.Join(a.dataDir, id+".knitproj.json"))
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

func writeJSONError(w http.ResponseWriter, code int, msg string) {
	writeJSON(w, code, map[string]string{"error": msg})
}
