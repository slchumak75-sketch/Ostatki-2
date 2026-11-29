# Журнал изменений («Вязальный Конструктор» / Knitting Studio)

Все значимые изменения фиксируются здесь, чтобы любой разработчик или ИИ-агент мог отследить историю решений и продолжить развитие проекта.

---

## [1.0.1] — 2026-11-28

### Изменено
- **Автоматический GitHub Release (`.github/workflows/knitting-studio-windows.yml`)**: публикация релиза `knitting-studio-v1` (`--latest=false`, чтобы не перекрывать `Latest` релиз основного проекта `Ostatki-2`) теперь выполняется автоматически при каждом `push` изменений в `knitting-studio/**` или workflow. В релиз прикрепляются `KnittingStudio.exe`, `KnittingStudio_Setup.exe` и `KnittingStudio_Windows_x64.zip`.

---

## [1.0.0] — 2026-11-28

### Добавлено
- **Изолированный проект в `knitting-studio/`** со своим `go.mod` (Go 1.24, без внешних зависимостей) и отдельным workflow `.github/workflows/knitting-studio-windows.yml`.
- **Ядро алгоритмов (`internal/server/web/engine.js`)**:
  - Учёт реальных пропорций петли по плотности `петель × рядов` на 10×10 см (`computeTargetRows`, предустановки для лицевой глади, жаккарда, платочной вязки, крючка, филейного вязания).
  - Resampling с box-усреднением и коррекцией яркости, контраста, насыщенности, зеркалирования и инверсии (`resampleRGBA`).
  - Квантизация палитры методом K-Means++ в перцептивном цветовом пространстве CIE L\*a\*b\* (`quantizePalette`) + поддержка фиксированных палитр пряжи.
  - Дизеринг: без дизеринга (`none`), Флойд-Стейнберг (`floyd-steinberg`), матрица Байера (`bayer`).
  - Постобработка: удаление одиночных/мелких петель (`despeckleGrid`), заливка (`floodFill`), сдвиг узора (`shiftGrid`), зеркалирование (`mirrorGridH`/`V`), слияние цветов палитры (`mergePaletteColors`).
  - Аналитика схемы (`analyzeChart`): расход петель по цветам, габариты в см, предупреждение о длинных протяжках (> 5 петель).
  - Генератор порядовой словесной инструкции (`generateRowInstructions`) для поворотного и кругового вязания.
  - 4 встроенных процедурных примера узоров (`snowflake`, `cat`, `fox`, `heart`).
- **Интерактивный редактор (`internal/server/web/index.html`, `styles.css`, `app.js`)**:
  - 4 режима отображения: Цвет + Символы, Только цвета, Ч/Б Символы для печати, Имитация петель (V-текстура).
  - Инструменты: Кисть (`B`), Заливка (`G`), Пипетка (`I`), Перемещение холста (`H` / колесо мыши / средняя и правая кнопка), Undo/Redo (40 шагов), смена оттенка пряжи на лету.
  - Вкладка «Вязать по рядам»: подсветка активного ряда на схеме, затемнение провязанных рядов, порядовая разбивка на цветные блоки, навигация клавишами `↑` / `↓` / `Space`.
  - Экспорт в **PNG** (с нумерацией и легендой), **SVG**, **TXT** (словесная инструкция), **Печать / PDF**, а также сохранение/импорт `.knitproj.json`.
- **Windows GUI-оболочка (`cmd/knitting-studio/main.go`, `internal/desktop/`, `internal/server/`)**:
  - Встраивание веб-интерфейса через `//go:embed all:web`.
  - Запуск в отдельном окне Edge/Chrome (`--app=...`, `--start-maximized`) со скрытием консоли (`HideConsole()`) и fallback через `ShellExecuteW`.
  - Локальная библиотека проектов в `%APPDATA%\KnittingStudio\projects`.
  - Режим `-server` для отладки и сетевого доступа.
- **Иконка и установщик Windows**:
  - Скрипт `tools/gen_icon.py`, сгенерированы `cmd/knitting-studio/winres/icon.ico` (16/32/48/256 px) и `favicon.png`.
  - `cmd/knitting-studio/winres/winres.json` и `installer/knitting-studio.nsi` (NSIS Setup.exe в `%LOCALAPPDATA%\Programs\KnittingStudio` без прав администратора).
- **Тесты и dev-сервер**:
  - `tests/engine.test.mjs` (7 модульных тестов ядра на `node --test`).
  - `internal/server/server_test.go` (тесты `/api/health` и CRUD `/api/projects`).
  - `dev-server.mjs` для запуска и Live Preview без установленного Go.
- **CI/CD (`.github/workflows/knitting-studio-windows.yml`)**:
  - Автоматическое тестирование, сборка `KnittingStudio.exe`, подпись SHA-256 Authenticode, сборка `KnittingStudio_Setup.exe` и `KnittingStudio_Windows_x64.zip`, публикация артефактов.
