package server

import (
	"os"
	"path/filepath"
	"testing"
)

// При отсутствии файла свойств первый запуск должен создать пустой
// действительный каталог в %APPDATA%\Ostatki2\properties-v5\properties.json
// (или XDG_CONFIG_HOME на Linux), чтобы файл существовал в хранилище данных.
func TestPropertiesCatalogCreatedOnFirstLoad(t *testing.T) {
	home := t.TempDir()
	t.Setenv("XDG_CONFIG_HOME", home)
	t.Setenv("APPDATA", home)

	app := New(false)
	latest := filepath.Join(home, "Ostatki2", "properties-v5", "properties.json")
	if err := app.loadPropertiesLocked(latest); err != nil {
		t.Fatalf("первое чтение отсутствующего файла свойств: %v", err)
	}
	if _, err := os.Stat(latest); err != nil {
		t.Fatalf("properties.json должен быть создан при первом чтении: %v", err)
	}

	// Повторное чтение существующего файла не должно завершаться ошибкой
	// и должно пометить свойства загруженными.
	if err := app.loadPropertiesLocked(latest); err != nil {
		t.Fatalf("повторное чтение созданного файла свойств: %v", err)
	}
	if !app.propertiesLoaded {
		t.Fatal("свойства должны быть помечены загруженными")
	}
	if len(app.properties) != 0 {
		t.Fatalf("пустой файл свойств не должен содержать отметок: %v", app.properties)
	}
}
