const fs=require('node:fs'),assert=require('node:assert/strict');
const html=fs.readFileSync('internal/server/web/index.html','utf8');
const win=fs.readFileSync('internal/desktop/open_windows.go','utf8');
assert.match(html,/Вариант 7\.42/,'Б98: bump release version');
for(const token of ['SetWindowsHookExW','whMouseLL','wmLButtonDown','wmNCHitTest','htCaption','preventAppWindowDrag','CallNextHookEx'])
  assert.ok(win.includes(token),`Б97: titlebar drag lock missing ${token}`);
assert.doesNotMatch(win,/--window-position=|--window-size=/,'Б98: не задавать браузеру размер/позицию окна вручную — максимизацией управляет Windows, иначе срезается левый край заголовка');
assert.doesNotMatch(win,/SetWinEventHook|eventSystemMoveSizeEnd|pinAppWindowAfterMove/,'Б97: no delayed snap-back; prevent the drag at mouse-down');
console.log('BATCH-97: app caption drag blocked while keeping normal maximized window: OK');
