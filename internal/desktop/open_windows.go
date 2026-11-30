//go:build windows

package desktop

import (
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"syscall"
	"time"
	"unsafe"
)

const (
	smCxScreen            = 0
	smCyScreen            = 1
	swShowMaximized       = 3
	eventSystemMoveSizeEnd = 0x000B
)

var (
	user32DLL              = syscall.NewLazyDLL("user32.dll")
	procGetSysMetrics      = user32DLL.NewProc("GetSystemMetrics")
	procEnumWindows        = user32DLL.NewProc("EnumWindows")
	procIsWindowVisible    = user32DLL.NewProc("IsWindowVisible")
	procShowWindow         = user32DLL.NewProc("ShowWindow")
	procGetWindowText      = user32DLL.NewProc("GetWindowTextW")
	procSetWinEventHook    = user32DLL.NewProc("SetWinEventHook")
	procGetMessage         = user32DLL.NewProc("GetMessageW")
	procTranslateMessage   = user32DLL.NewProc("TranslateMessage")
	procDispatchMessage    = user32DLL.NewProc("DispatchMessageW")

	shell32DLL       = syscall.NewLazyDLL("shell32.dll")
	procShellExecute = shell32DLL.NewProc("ShellExecuteW")

	kernel32DLL       = syscall.NewLazyDLL("kernel32.dll")
	procGetConsoleWnd = kernel32DLL.NewProc("GetConsoleWindow")
	procFreeConsole   = kernel32DLL.NewProc("FreeConsole")

	appWindowMoveHook uintptr
	appWindowPinOnce sync.Once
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
			// Chromium может передать запуск существующему процессу, поэтому
			// находим окно по заголовку и дополнительно фиксируем maximize после
			// перетаскивания, чтобы оно не оставалось в плавающем состоянии.
			go maximizeAppWindow("Заказ — Вариант")
			go pinAppWindowAfterMove()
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
	go maximizeAppWindow("Заказ — Вариант")
	go pinAppWindowAfterMove()
	return nil
}

// maximizeAppWindow ищет видимые окна по заголовку страницы, а не PID
// процесса-лаунчера: Chromium может передать --app URL уже работающему
// процессу, поэтому PID cmd.Process не обязательно владеет новым окном.
// SW_MAXIMIZE разворачивает обычное окно с рамкой, не включает fullscreen.
func maximizeAppWindow(titleFragment string) {
	if titleFragment == "" {
		return
	}
	found := false
	callback := syscall.NewCallback(func(hwnd uintptr) uintptr {
		visible, _, _ := procIsWindowVisible.Call(hwnd)
		if visible == 0 {
			return 1
		}
		buf := make([]uint16, 512)
		length, _, _ := procGetWindowText.Call(hwnd, uintptr(unsafe.Pointer(&buf[0])), uintptr(len(buf)))
		if length == 0 || !strings.Contains(syscall.UTF16ToString(buf), titleFragment) {
			return 1
		}
		procShowWindow.Call(hwnd, uintptr(swShowMaximized))
		found = true
		return 1 // развернуть все экземпляры окна приложения, если их несколько
	})
	for i := 0; i < 200; i++ {
		found = false
		procEnumWindows.Call(callback, 0)
		if found {
			return
		}
		time.Sleep(50 * time.Millisecond)
	}
}

// pinAppWindowAfterMove reinstates maximized state when Windows reports that
// the app window has finished moving/resizing (for example, drag from titlebar
// restores a maximized window to a floating one). A locked OS thread pumps
// WinEvent messages so the app stays anchored without polling or stealing focus.
func pinAppWindowAfterMove() {
	appWindowPinOnce.Do(func() {
		go func() {
			runtime.LockOSThread()
			defer runtime.UnlockOSThread()
			callback := syscall.NewCallback(func(_ uintptr, event uint32, hwnd uintptr, _ int32, _ int32, _ uint32, _ uint32) uintptr {
				if event != eventSystemMoveSizeEnd || hwnd == 0 {
					return 0
				}
				buf := make([]uint16, 512)
				length, _, _ := procGetWindowText.Call(hwnd, uintptr(unsafe.Pointer(&buf[0])), uintptr(len(buf)))
				if length > 0 && strings.Contains(syscall.UTF16ToString(buf), "Заказ — Вариант") {
					procShowWindow.Call(hwnd, uintptr(swShowMaximized))
				}
				return 0
			})
			const wineventOutOfContext = 0
			hook, _, _ := procSetWinEventHook.Call(eventSystemMoveSizeEnd, eventSystemMoveSizeEnd, 0, callback, 0, 0, wineventOutOfContext)
			if hook == 0 {
				return
			}
			appWindowMoveHook = hook
			// MSG is 48 bytes on Windows x64; uintptr-aligned storage is ample
			// on x86 too, and we only pass it through the Win32 message APIs.
			var message [8]uintptr
			for {
				result, _, _ := procGetMessage.Call(uintptr(unsafe.Pointer(&message[0])), 0, 0, 0)
				if int32(result) <= 0 {
					return
				}
				procTranslateMessage.Call(uintptr(unsafe.Pointer(&message[0])))
				procDispatchMessage.Call(uintptr(unsafe.Pointer(&message[0])))
			}
		}()
	})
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
