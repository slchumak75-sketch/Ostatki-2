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
	smCxScreen       = 0
	smCyScreen       = 1
	swShowMaximized  = 3
	whMouseLL        = 14
	wmLButtonDown    = 0x0201
	wmNCHitTest      = 0x0084
	htCaption        = 2
	gaRoot           = 2
	smtoAbortIfHung  = 0x0002
)

var (
	user32DLL              = syscall.NewLazyDLL("user32.dll")
	procGetSysMetrics      = user32DLL.NewProc("GetSystemMetrics")
	procEnumWindows        = user32DLL.NewProc("EnumWindows")
	procIsWindowVisible    = user32DLL.NewProc("IsWindowVisible")
	procShowWindow         = user32DLL.NewProc("ShowWindow")
	procGetWindowText       = user32DLL.NewProc("GetWindowTextW")
	procSetWindowsHookEx    = user32DLL.NewProc("SetWindowsHookExW")
	procCallNextHookEx      = user32DLL.NewProc("CallNextHookEx")
	procWindowFromPoint     = user32DLL.NewProc("WindowFromPoint")
	procGetAncestor         = user32DLL.NewProc("GetAncestor")
	procSendMessageTimeout  = user32DLL.NewProc("SendMessageTimeoutW")
	procGetMessage          = user32DLL.NewProc("GetMessageW")

	shell32DLL       = syscall.NewLazyDLL("shell32.dll")
	procShellExecute = shell32DLL.NewProc("ShellExecuteW")

	kernel32DLL       = syscall.NewLazyDLL("kernel32.dll")
	procGetConsoleWnd = kernel32DLL.NewProc("GetConsoleWindow")
	procFreeConsole   = kernel32DLL.NewProc("FreeConsole")

	appWindowMouseHook     uintptr
	appWindowMouseCallback uintptr
	appWindowDragLockOnce  sync.Once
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
			// находим окно по заголовку. Низкоуровневый mouse hook не позволяет
			// случайным drag-жестом перевести maximize-окно в плавающий режим.
			go maximizeAppWindow("Заказ — Вариант")
			go preventAppWindowDrag()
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
	go preventAppWindowDrag()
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

// preventAppWindowDrag blocks mouse-downs on the native title-bar caption for
// the app only. Windows normally restores a maximized window to a floating
// window when its title bar is dragged; filtering the caption press prevents
// that movement while keeping the normal window frame and its system buttons.
func preventAppWindowDrag() {
	appWindowDragLockOnce.Do(func() {
		go func() {
			runtime.LockOSThread()
			defer runtime.UnlockOSThread()

			callback := syscall.NewCallback(func(code int32, message uintptr, data uintptr) uintptr {
				if code >= 0 && message == wmLButtonDown && data != 0 {
					mouse := (*lowLevelMouseData)(unsafe.Pointer(data))
					point := packScreenPoint(mouse.Point.X, mouse.Point.Y)
					hwnd, _, _ := procWindowFromPoint.Call(point)
					if hwnd != 0 {
						root, _, _ := procGetAncestor.Call(hwnd, gaRoot)
						if root != 0 {
							buf := make([]uint16, 512)
							length, _, _ := procGetWindowText.Call(root, uintptr(unsafe.Pointer(&buf[0])), uintptr(len(buf)))
							if length > 0 && strings.Contains(syscall.UTF16ToString(buf), "Заказ — Вариант") {
								var hit uintptr
								packedPoint := packHitTestPoint(mouse.Point.X, mouse.Point.Y)
								procSendMessageTimeout.Call(
									root, wmNCHitTest, 0, packedPoint,
									smtoAbortIfHung, 50, uintptr(unsafe.Pointer(&hit)),
								)
								if hit == htCaption {
									return 1 // consume caption press; titlebar buttons remain usable
								}
							}
						}
					}
				}
				result, _, _ := procCallNextHookEx.Call(0, uintptr(code), message, data)
				return result
			})
			appWindowMouseCallback = callback // keep the callback rooted for the hook lifetime
			hook, _, _ := procSetWindowsHookEx.Call(whMouseLL, callback, 0, 0)
			if hook == 0 {
				return
			}
			appWindowMouseHook = hook

			// A low-level mouse hook is dispatched on this thread and requires a
			// message loop. No translation or dispatch is needed for hook events.
			var message [8]uintptr
			for {
				result, _, _ := procGetMessage.Call(uintptr(unsafe.Pointer(&message[0])), 0, 0, 0)
				if int32(result) <= 0 {
					return
				}
			}
		}()
	})
}

type winPoint struct {
	X int32
	Y int32
}

type lowLevelMouseData struct {
	Point     winPoint
	MouseData uint32
	Flags     uint32
	Time      uint32
	ExtraInfo uintptr
}

// WindowFromPoint receives POINT by value (two 32-bit coordinates), whereas
// WM_NCHITTEST packs signed 16-bit screen coordinates into LPARAM.
func packScreenPoint(x, y int32) uintptr {
	return uintptr(uint64(uint32(x)) | uint64(uint32(y))<<32)
}

func packHitTestPoint(x, y int32) uintptr {
	return uintptr(uint32(uint16(x)) | uint32(uint16(y))<<16)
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
