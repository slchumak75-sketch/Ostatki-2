//go:build windows

package desktop

import (
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
	"time"
	"unsafe"
)

const (
	smCxScreen      = 0
	smCyScreen      = 1
	swShowMaximized = 3
)

var (
	user32DLL         = syscall.NewLazyDLL("user32.dll")
	procGetSysMetrics       = user32DLL.NewProc("GetSystemMetrics")
	procEnumWindows         = user32DLL.NewProc("EnumWindows")
	procIsWindowVisible     = user32DLL.NewProc("IsWindowVisible")
	procShowWindow          = user32DLL.NewProc("ShowWindow")
	procGetWindowProcessID  = user32DLL.NewProc("GetWindowThreadProcessId")

	shell32DLL       = syscall.NewLazyDLL("shell32.dll")
	procShellExecute = shell32DLL.NewProc("ShellExecuteW")

	kernel32DLL       = syscall.NewLazyDLL("kernel32.dll")
	procGetConsoleWnd = kernel32DLL.NewProc("GetConsoleWindow")
	procFreeConsole   = kernel32DLL.NewProc("FreeConsole")
)

// HideConsole отключает процесс от консоли, из которой он был запущен:
// чёрное окно консоли (в Windows 11 — вкладка Windows Terminal) закрывается,
// и на панели задач остаётся только графическое окно приложения с иконкой
// из ресурсов EXE. В режимах -server/-headless и при ошибке открытия GUI
// консоль сохраняется для журнала.
func HideConsole() {
	if h, _, _ := procGetConsoleWnd.Call(); h != 0 {
		procFreeConsole.Call()
	}
}

func primaryScreenSize() (int, int) {
	w, _, _ := procGetSysMetrics.Call(smCxScreen)
	h, _, _ := procGetSysMetrics.Call(smCyScreen)
	width, height := int(w), int(h)
	if width < 800 {
		width = 1920
	}
	if height < 600 {
		height = 1080
	}
	return width, height
}

func prepareWindowedMaxProfile(profileDir string, screenW, screenH int) {
	defaultDir := filepath.Join(profileDir, "Default")
	_ = os.MkdirAll(defaultDir, 0o755)

	prefsPath := filepath.Join(defaultDir, "Preferences")
	prefs := map[string]any{
		"browser": map[string]any{
			"has_seen_welcome_page": true,
			"window_placement": map[string]any{
				"left":       0,
				"top":        0,
				"right":      screenW,
				"bottom":     screenH,
				"maximized":  true,
				"fullscreen": false,
			},
		},
	}
	if raw, err := os.ReadFile(prefsPath); err == nil {
		var existing map[string]any
		if json.Unmarshal(raw, &existing) == nil && existing != nil {
			bMap, _ := existing["browser"].(map[string]any)
			if bMap == nil {
				bMap = map[string]any{}
			}
			bMap["window_placement"] = map[string]any{
				"left":       0,
				"top":        0,
				"right":      screenW,
				"bottom":     screenH,
				"maximized":  true,
				"fullscreen": false,
			}
			existing["browser"] = bMap
			prefs = existing
		}
	}
	if data, err := json.Marshal(prefs); err == nil {
		_ = os.WriteFile(prefsPath, data, 0o644)
	}
}

// OpenAppWindow открывает HTML GUI на Windows в развёрнутом на весь экран окне приложения
// (Edge / Chrome App Mode с --start-maximized без полноэкранной всплывающей сверху панели «Свернуть / Закрыть»).
func OpenAppWindow(url string) error {
	screenW, screenH := primaryScreenSize()
	candidates := findChromiumAppBinaries()
	// Имя профиля меняется при смене иконки/оформления приложения: в профиле
	// браузера кэшируется favicon, и старый кэш показывал бы прежнюю иконку
	// на панели задач (иконку окна в --app режиме браузер берёт из favicon).
	profileDir := filepath.Join(os.TempDir(), "Ostatki2GUIProfileV8Max")
	prepareWindowedMaxProfile(profileDir, screenW, screenH)

	for _, bin := range candidates {
		cmd := exec.Command(
			bin,
			"--app="+url,
			"--start-maximized",
			"--window-position=0,0",
			fmt.Sprintf("--window-size=%d,%d", screenW, screenH),
			"--user-data-dir="+profileDir,
			"--no-first-run",
			"--no-default-browser-check",
			"--disable-features=TranslateUI",
		)
		if err := cmd.Start(); err == nil {
			// Chromium/Edge иногда открывает app-окно в обычном размере,
			// несмотря на --start-maximized (особенно при восстановлении
			// сохранённой позиции). Повторно применяем Win32 maximize именно
			// к окну процесса браузера после появления top-level HWND.
			go maximizeBrowserWindow(cmd.Process.Pid)
			return nil
		}
	}

	// Штатный системный вызов Win32 ShellExecuteW с разворотом окна на весь экран (SW_SHOWMAXIMIZED)
	verbPtr, err := syscall.UTF16PtrFromString("open")
	if err != nil {
		return err
	}
	urlPtr, err := syscall.UTF16PtrFromString(url)
	if err != nil {
		return err
	}
	ret, _, callErr := procShellExecute.Call(
		0,
		uintptr(unsafe.Pointer(verbPtr)),
		uintptr(unsafe.Pointer(urlPtr)),
		0,
		0,
		uintptr(swShowMaximized),
	)
	if ret <= 32 {
		return fmt.Errorf("ShellExecuteW error code %d: %w", ret, callErr)
	}
	return nil
}

// maximizeBrowserWindow ждёт основное окно Chromium и разворачивает его
// системным состоянием SW_MAXIMIZE (кнопка окна становится «сдвоенный квадрат»,
// в отличие от полноэкранного режима без рамки).
func maximizeBrowserWindow(pid int) {
	if pid <= 0 {
		return
	}
	found := false
	callback := syscall.NewCallback(func(hwnd uintptr) uintptr {
		visible, _, _ := procIsWindowVisible.Call(hwnd)
		if visible == 0 {
			return 1
		}
		var windowPID uint32
		procGetWindowProcessID.Call(hwnd, uintptr(unsafe.Pointer(&windowPID)))
		if int(windowPID) != pid {
			return 1
		}
		procShowWindow.Call(hwnd, uintptr(swShowMaximized))
		found = true
		return 0
	})
	for i := 0; i < 200; i++ {
		procEnumWindows.Call(callback, 0)
		if found {
			return
		}
		time.Sleep(50 * time.Millisecond)
	}
}

func findChromiumAppBinaries() []string {
	var paths []string
	envRoots := []string{
		os.Getenv("ProgramFiles(x86)"),
		os.Getenv("ProgramFiles"),
		os.Getenv("LOCALAPPDATA"),
	}
	relTargets := []string{
		filepath.Join("Microsoft", "Edge", "Application", "msedge.exe"),
		filepath.Join("Google", "Chrome", "Application", "chrome.exe"),
	}
	for _, root := range envRoots {
		if root == "" {
			continue
		}
		for _, rel := range relTargets {
			full := filepath.Join(root, rel)
			if info, err := os.Stat(full); err == nil && !info.IsDir() {
				paths = append(paths, full)
			}
		}
	}
	return paths
}
