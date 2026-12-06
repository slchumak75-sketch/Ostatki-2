const fs=require('node:fs'),assert=require('node:assert/strict');
// Б98: обновление должно дождаться всех экземпляров, подготовить временную
// копию в папке назначения и заменить EXE без усечения старого файла.
const upd=fs.readFileSync('internal/server/update_windows.go','utf8');
assert.ok(upd.includes('Get-TargetProcesses'),'Б98: проверяются все процессы по точному пути EXE');
assert.ok(upd.includes('Ostatki2Update'),'Б98: повторные клики не запускают конкурирующие обновления');
assert.ok(upd.includes('Wait-Process -Id $targetPid -Timeout 120'),'Б98: сначала ожидается завершение обновляемого процесса');
assert.ok(upd.includes("$stage = $dst + '.update-' + $targetPid + '.tmp'"),'Б98: для попытки создаётся уникальный временный файл');
assert.ok(upd.includes('Copy-Item -LiteralPath $src -Destination $stage'),'Б98: источник не копируется напрямую поверх работающего EXE');
assert.ok(upd.includes('Move-Item -LiteralPath $stage -Destination $dst -Force'),'Б98: замена выполняется из полной временной копии');
assert.ok(upd.includes("$i -lt 120 -and -not $ok"),'Б98: есть запас повторных попыток на блокировку антивирусом');
assert.ok(upd.includes('replace retry '),'Б98: неудачные попытки попадают в журнал');
assert.ok(upd.includes('PID:'),'Б98: сообщение объясняет, если процесс продолжает держать EXE');
console.log('BATCH-98: updater waits for locked processes and stages EXE replacement safely: OK');
