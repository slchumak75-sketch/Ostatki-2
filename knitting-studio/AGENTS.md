# Руководство для ИИ-агентов и разработчиков (`knitting-studio/AGENTS.md`)

Данный документ описывает архитектуру, алгоритмы, правила изоляции, тесты и процесс автоматической сборки Windows-приложения **«Вязальный Конструктор»** (`knitting-studio/`).

---

## 1. Изоляция внутри репозитория `Ostatki-2`

- Приложение полностью изолировано в каталоге `knitting-studio/` со своим `go.mod` (`module github.com/slchumak75-sketch/knitting-studio`).
- **Не изменять** файлы основного проекта `Ostatki-2` (`cmd/`, `internal/`, `variants/`, `installer/ostatki.nsi`, `.github/workflows/build.yml`) при работе над «Вязальным Конструктором».
- Благодаря отдельному `knitting-studio/go.mod`, команды `go vet ./...` и `go test ./...` в корне репозитория `Ostatki-2` не затрагивают `knitting-studio/` и наоборот.
- Все зависимости Go — **только стандартная библиотека Go 1.24** (`CGO_ENABLED=0`), что гарантирует быструю кросс-компиляцию для Windows x64 без внешних пакетов.

---

## 2. Карта файлов

```text
knitting-studio/
├── AGENTS.md                           # Этот файл: архитектура и инструкции для агентов
├── CHANGELOG.md                        # Подробный журнал всех изменений
├── README.md                           # Документация пользователя
├── go.mod                              # Изолированный Go-модуль (stdlib only)
├── dev-server.mjs                      # Локальный Node.js сервер для превью/разработки без Go
├── cmd/knitting-studio/
│   ├── main.go                         # Точка входа (GUI-режим и -server режим)
│   └── winres/
│       ├── winres.json                 # Манифест DPI, версия и ресурсы Windows EXE
│       └── icon.ico                    # Мульти-размерная иконка (16, 32, 48, 256 px)
├── internal/
│   ├── desktop/
│   │   ├── open_windows.go             # Запуск Edge/Chrome --app=... и HideConsole() на Windows
│   │   └── open_other.go               # Заглушка открытия браузера для Linux/macOS
│   └── server/
│       ├── server.go                   # HTTP-сервер, //go:embed web, API проектов /api/projects
│       ├── server_test.go              # Автотесты HTTP API (health, CRUD проектов, валидация ID)
│       └── web/
│           ├── index.html              # Интерфейс: «Схема по фото», «3D-модель (все стороны)», «Мотивы и сумки (Крючок)»
│           ├── styles.css              # Стилизация + @media print для печати/PDF
│           ├── engine.js               # Алгоритмы конвертации фото в петли (браузер и Node.js)
│           ├── analyzer.js             # Анализ структуры фото, автообрезка скриншотов, рельеф/ажур
│           ├── preview3d.js            # Вырезание по контуру (лассо/полигон) и 3D-рендер со всех сторон
│           ├── motif.js                # Схемы мотивов крючком и сотовая раскладка сумки-хобо
│           ├── app.js                  # Контроллер холста, контурного лассо, 3D-сцены, мотивов и трекера
│           └── favicon.png             # Иконка окна браузера (64x64)
├── examples/
│   ├── sumka_romashka_shema.png        # Готовая печатная схема сумки-хобо (38 цветочных мотивов)
│   └── sumka_romashka_shema.svg        # Векторный вариант схемы сумки-хобо
├── installer/
│   └── knitting-studio.nsi             # Скрипт NSIS-установщика Windows x64 (установка в %LOCALAPPDATA%)
├── tests/
│   ├── engine.test.mjs                 # Автотесты ядра фото-конвертера на node --test
│   ├── analyzer.test.mjs               # Автотесты анализатора фото, скриншотов и рельефных символов
│   ├── preview3d.test.mjs              # Автотесты контурной маски и 3D-мешей
│   └── motif.test.mjs                  # Автотесты раскладки мотивов и сумок на node --test
└── tools/
    ├── gen_icon.py                     # Генератор icon.ico и favicon.png (чистый Python stdlib)
    └── gen_bag_chart.py                # Генератор печатной схемы сумки-хобо в SVG и PNG
```

---

## 3. Архитектурные решения и математика алгоритмов (`engine.js`)

1. **Пропорции петли (Gauge Aspect Ratio):**
   - В вязании петля не квадратная: при плотности `S` петель × `R` рядов на 10×10 см ширина одной петли `10/S`, высота `10/R`, отношение `cellH / cellW = S / R`.
   - `computeTargetRows(srcW, srcH, targetStitches, S, R) = round(targetStitches * (srcH / srcW) * (R / S))`.
   - Это же соотношение `cellH = cellW * (S / R)` применяется при отрисовке на `<canvas>` и в экспорте PNG/SVG, чтобы круг на фотографии оставался кругом в реальном вязаном полотне.
2. **Перцептивная квантизация цветов (`quantizePalette`):**
   - Преобразование sRGB → **CIE L\*a\*b\*** (`rgbToLab`), расстояние ΔE² (`labDistanceSq`).
   - Детерминированная инициализация Farthest-Point + 12 итераций K-Means в пространстве Lab; палитра сортируется от светлых к тёмным цветам.
   - Поддерживаются предустановленные/фиксированные палитры ниток (`PALETTE_PRESETS`).
3. **Дизеринг и очистка шума:**
   - `mapToPaletteGrid`: режимы `none`, `floyd-steinberg`, `bayer` (матрица 4×4).
   - `despeckleGrid`: поиск связных компонент (4-связность) размером ≤ `maxIsland` (1 или 2 петли) и замена на самый частый цвет среди соседей — устраняет одиночные «мусорные» петли.
4. **Инструменты редактора и трекер рядов:**
   - Инструменты в `app.js`: `brush`, `fill` (`floodFill`), `picker`, `pan`, `mirrorGridH`, `shiftGrid`, `mergePaletteColors`, стек Undo/Redo до 40 шагов.
   - `analyzeChart`: подсчёт петель и % по цветам, физический размер в см, оценка максимальной протяжки между петлями одного цвета (предупреждение при > 5 петель).
   - `generateRowInstructions`: генерация порядовой инструкции (поддержка счёта снизу вверх / сверху вниз, поворотное чередование лиц.← / изн.→ или круговое вязание).

---

## 4. HTTP API и хранение проектов (`internal/server/server.go`)

- `GET /api/health` → `{ status, app, version, desktopMode }`
- `GET /api/projects` → список метаданных сохранённых схем из `%APPDATA%\KnittingStudio\projects` (Linux: `~/.config/KnittingStudio/projects`)
- `POST /api/projects` → сохранение схемы `<id>.knitproj.json` (ID валидируется `^[a-zA-Z0-9_-]{1,64}$`)
- `GET /api/projects/{id}` → загрузка полной схемы
- `DELETE /api/projects/{id}` → удаление схемы
- `POST /api/shutdown` → завершение процесса в десктоп-режиме

---

## 5. Команды проверки и запуска

```bash
# 1. Тесты алгоритмов (Node.js 22+)
node --test knitting-studio/tests/engine.test.mjs

# 2. Запуск локального dev-сервера для Live Preview (без Go)
node knitting-studio/dev-server.mjs

# 3. Тесты Go-сервера (если установлен Go 1.24+)
cd knitting-studio && go vet ./... && go test -v -race ./...

# 4. Перегенерация иконки приложения (если менялся дизайн в tools/gen_icon.py)
python3 knitting-studio/tools/gen_icon.py
```

---

## 6. Автоматическая сборка Windows x64 (GitHub Actions)

- Workflow: `.github/workflows/knitting-studio-windows.yml`.
- Запускается автоматически при любом `push` в ветку, если затронуты файлы `knitting-studio/**` или сам workflow.
- Этапы CI:
  1. Запуск `node --test knitting-studio/tests/engine.test.mjs`, `go vet ./...`, `go test -v -race ./...`.
  2. Генерация PE-ресурса `rsrc_windows_amd64.syso` через `go-winres`.
  3. Кросс-компиляция `KnittingStudio.exe` (`-H=windowsgui`) и `KnittingStudio_cli.exe`.
  4. Подпись Authenticode SHA-256 (`osslsigncode`).
  5. Сборка установщика `KnittingStudio_Setup.exe` (`makensis` + `installer/knitting-studio.nsi`) и портативного архива `KnittingStudio_Windows_x64.zip`.
  6. Загрузка артефакта `KnittingStudio-Windows-x64` и автоматическая публикация GitHub Release `knitting-studio-v1` (`--latest=false`, при `push` или `workflow_dispatch`).

---

## 7. Идеи для продолжения разработки (Roadmap для следующих агентов)

1. **Палитры реальных производителей пряжи** (YarnArt, Drops, Alize, Пехорка) с базой артикулов цветов и приблизительным расходом пряжи в метрах/граммах.
2. **Генератор ажурных и теневых узоров** (символы накидов, убавок 2 вместе с наклоном влево/вправо, изнаночных/лицевых петель).
3. **Загрузка PDF / вырезание фрагмента (Crop Tool)** перед конвертацией картинки в сетку.
4. **Автообновление из GitHub Releases** внутри окна приложения (аналогично механизму обновления в `Ostatki-2`).
