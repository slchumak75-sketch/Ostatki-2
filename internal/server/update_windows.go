//go:build windows

package server

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
)

// Батч-83: самообновление заменой EXE. Запущенная программа не может
// перезаписать сама себя, поэтому ставится помощник на PowerShell:
// ждёт завершения текущего процесса, копирует новый EXE поверх текущего
// и запускает программу снова.
// Б87: помощник — ВИДИМОЕ окно «Обновление программы» с шагами на экране
// (раньше был скрытым: при сбое пользователь видел только закрывшуюся
// программу и старую версию при запуске). Перед заменой он ждёт завершения
// всех процессов именно этой программы, сначала подготавливает временную
// копию в папке назначения и только затем атомарно заменяет EXE. При неудаче
// окно показывает причину; успех/неудача пишутся и в журнал
// %TEMP%\ostatki_update.log, при неудаче — ещё заметка на рабочий стол.
// Скрипт пишется с UTF-8 BOM, иначе PowerShell 5.1 читает его как ANSI
// и русские строки превращаются в «кракозябры».
func psQuote(s string) string {
	return "'" + strings.ReplaceAll(s, "'", "''") + "'"
}

func stageSelfUpdate(srcPath, exePath string, pid int) error {
	lines := []string{
		"$ErrorActionPreference = 'SilentlyContinue'",
		"$Host.UI.RawUI.WindowTitle = 'Обновление программы Остатки 2'",
		fmt.Sprintf("$targetPid = %d", pid),
		"$src = " + psQuote(srcPath),
		"$dst = " + psQuote(exePath),
		"$stage = $dst + '.update-' + $targetPid + '.tmp'",
		"$log = Join-Path $env:TEMP 'ostatki_update.log'",
		"function Note($t) { try { Add-Content -LiteralPath $log -Value ((Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + ' ' + $t) -Encoding UTF8 } catch {} }",
		"$updateMutex = New-Object System.Threading.Mutex($false, 'Local\\Ostatki2Update')",
		"$ownsUpdateMutex = $false",
		"try { $ownsUpdateMutex = $updateMutex.WaitOne(0) } catch [System.Threading.AbandonedMutexException] { $ownsUpdateMutex = $true }",
		"if (-not $ownsUpdateMutex) { Note 'another updater is already running'; Write-Host 'Уже выполняется другое обновление программы. Не запускайте второе окно; дождитесь завершения первого.' -ForegroundColor Yellow; Read-Host 'Нажмите Enter, чтобы закрыть это окно'; exit 0 }",
		"function Get-TargetProcesses { @(Get-Process -ErrorAction SilentlyContinue | Where-Object { try { $_.Path -and [String]::Equals([IO.Path]::GetFullPath($_.Path), [IO.Path]::GetFullPath($dst), [StringComparison]::OrdinalIgnoreCase) } catch { $false } }) }",
		"function Fail($t) { Note ('FAIL: ' + $t); try { Remove-Item -LiteralPath $stage -Force -ErrorAction SilentlyContinue } catch {}; Write-Host ''; Write-Host ('Обновление не удалось: ' + $t) -ForegroundColor Red; Write-Host 'Что делать: закройте все окна программы и запустите её снова, затем повторите обновление тем же файлом. Если не поможет — пришлите файл %TEMP%\\ostatki_update.log.'; try { Set-Content -LiteralPath (Join-Path ([Environment]::GetFolderPath('Desktop')) 'Обновление программы не удалось.txt') -Value ('Обновление программы «Остатки 2» не удалось: ' + $t + '. Подробности: %TEMP%\\ostatki_update.log') -Encoding UTF8 } catch {}; Read-Host 'Нажмите Enter, чтобы закрыть это окно'; Remove-Item -LiteralPath $PSCommandPath -Force; exit 1 }",
		"Write-Host 'Программа обновляется…' -ForegroundColor Cyan",
		"Write-Host ''",
		"Write-Host ('Файл новой версии: ' + $src)",
		"Write-Host ('Обновляемая программа: ' + $dst)",
		"Write-Host ''",
		"Note ('update start: ' + $src + ' -> ' + $dst)",
		"if (-not (Test-Path -LiteralPath $src)) { Fail 'файл новой версии не найден (возможно, его удалили или переместили из Загрузок)' }",
		"Write-Host 'Шаг 1 из 3. Закрываем программу и другие её окна…'",
		"try { Wait-Process -Id $targetPid -Timeout 120 -ErrorAction Stop; Note 'updating process exited' } catch { Note ('updating process wait: ' + $_.Exception.Message) }",
		"$waitUntil = (Get-Date).AddSeconds(120)",
		"$running = @(Get-TargetProcesses)",
		"while ($running.Count -gt 0 -and (Get-Date) -lt $waitUntil) {",
		"  Note ('waiting for app PID(s): ' + (($running | ForEach-Object { $_.Id }) -join ','))",
		"  Start-Sleep -Seconds 2",
		"  $running = @(Get-TargetProcesses)",
		"}",
		"if ($running.Count -gt 0) { Fail ('ещё запущены окна программы, PID: ' + (($running | ForEach-Object { $_.Id }) -join ', ') + '. Закройте все окна программы и повторите обновление') }",
		"Start-Sleep -Milliseconds 500",
		"Write-Host 'Шаг 2 из 3. Проверяем и устанавливаем новую версию…'",
		"try {",
		"  Remove-Item -LiteralPath $stage -Force -ErrorAction SilentlyContinue",
		"  Copy-Item -LiteralPath $src -Destination $stage -Force -ErrorAction Stop",
		"  if ((Get-Item -LiteralPath $stage).Length -ne (Get-Item -LiteralPath $src).Length) { Fail 'временная копия новой версии записалась не полностью' }",
		"  Note ('staged new EXE: ' + (Get-Item -LiteralPath $stage).Length + ' bytes')",
		"} catch { Fail ('не удалось подготовить новую версию рядом с программой: ' + $_.Exception.Message + '. Проверьте права на папку назначения и свободное место') }",
		"$ok = $false",
		"$lastReplaceError = ''",
		"for ($i = 0; $i -lt 120 -and -not $ok; $i++) {",
		"  try { Move-Item -LiteralPath $stage -Destination $dst -Force -ErrorAction Stop; $ok = $true } catch { $lastReplaceError = $_.Exception.Message; if (($i % 5) -eq 0) { Note ('replace retry ' + $i + ': ' + $lastReplaceError) }; Start-Sleep -Seconds 1 }",
		"}",
		"if (-not $ok) { $running = @(Get-TargetProcesses); $pids = ($running | ForEach-Object { $_.Id }) -join ', '; $detail = 'Windows не разрешила заменить EXE: ' + $lastReplaceError; if ($pids) { $detail += '. Программа всё ещё запущена, PID: ' + $pids }; Fail ($detail + '. Закройте все окна программы; если она в Program Files — установите версию через Setup') }",
		"if ((Get-Item -LiteralPath $dst).Length -ne (Get-Item -LiteralPath $src).Length) { Fail 'новый файл записался не полностью' }",
		"Note 'replaced OK'",
		"Write-Host 'Шаг 3 из 3. Запускаем новую версию…'",
		"Start-Process -FilePath $dst",
		"Start-Sleep -Seconds 3",
		"$running = Get-Process | Where-Object { $_.Path -eq $dst }",
		"if (-not $running) { Start-Process -FilePath $dst; Start-Sleep -Seconds 2 }",
		"Note 'started'",
		"Write-Host ''",
		"Write-Host 'Готово! Открылось окно новой версии программы.' -ForegroundColor Green",
		"Write-Host 'Это окно закроется само через несколько секунд.'",
		"Start-Sleep -Seconds 4",
		"Remove-Item -LiteralPath $PSCommandPath -Force",
		"",
	}
	scriptPath := filepath.Join(os.TempDir(), fmt.Sprintf("ostatki_update_%d.ps1", pid))
	content := append([]byte{0xEF, 0xBB, 0xBF}, []byte(strings.Join(lines, "\r\n"))...)
	if err := os.WriteFile(scriptPath, content, 0o600); err != nil {
		return err
	}
	// Видимое окно обновления: без -WindowStyle Hidden (батч-87).
	cmd := exec.Command("powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", scriptPath)
	if err := cmd.Start(); err != nil {
		_ = os.Remove(scriptPath)
		return err
	}
	return nil
}

// Батч-83: выбран файл установщика (…_Setup.exe) — просто запускаем его,
// программа закроется штатно, дальше работает мастер установки.
func launchUpdateInstaller(path string) error {
	cmd := exec.Command(path)
	return cmd.Start()
}
