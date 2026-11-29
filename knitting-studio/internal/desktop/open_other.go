//go:build !windows

package desktop

import (
	"os/exec"
	"runtime"
)

// HideConsole на не-Windows платформах ничего не делает.
func HideConsole() {}

// OpenAppWindow пытается открыть системный браузер по умолчанию (Linux/macOS).
func OpenAppWindow(url string) error {
	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "darwin":
		cmd = exec.Command("open", url)
	default:
		cmd = exec.Command("xdg-open", url)
	}
	return cmd.Start()
}
