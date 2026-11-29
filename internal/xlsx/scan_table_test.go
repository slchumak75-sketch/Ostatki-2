package xlsx

import (
	"archive/zip"
	"bytes"
	"io"
	"strings"
	"testing"
)

// Батч-91: «Сохранить в Excel» из окон «Задвоенный товар»/«Неактуальный товар».
func TestGenerateScanTableXLSX(t *testing.T) {
	raw, err := GenerateScanTableXLSX("Задвоенный товар",
		[]string{"Склад", "Наименование", "Остаток"},
		[][]string{
			{"Мир", "Краска белая 1л", "12.5"},
			{"Мир", "Клей", "текст вместо числа"},
		},
		map[int]bool{2: true})
	if err != nil {
		t.Fatal(err)
	}
	zr, err := zip.NewReader(bytes.NewReader(raw), int64(len(raw)))
	if err != nil {
		t.Fatal(err)
	}
	var sheet, workbook string
	for _, f := range zr.File {
		r, _ := f.Open()
		data, _ := io.ReadAll(r)
		r.Close()
		switch f.Name {
		case "xl/worksheets/sheet1.xml":
			sheet = string(data)
		case "xl/workbook.xml":
			workbook = string(data)
		}
	}
	if !strings.Contains(workbook, "Задвоенный товар") {
		t.Fatalf("имя листа не попало в workbook.xml: %s", workbook)
	}
	for _, want := range []string{"Склад", "Наименование", "Остаток", "Краска белая 1л", "Клей"} {
		if !strings.Contains(sheet, want) {
			t.Fatalf("в листе нет %q: %s", want, sheet)
		}
	}
	// Числовой столбец: 12.5 записано числом, а не текстом.
	if !strings.Contains(sheet, "<v>12.5</v>") {
		t.Fatalf("числовая ячейка не записана числом: %s", sheet)
	}
	if !strings.Contains(sheet, `ref="A1:C3"`) {
		t.Fatalf("нет автофильтра A1:C3: %s", sheet)
	}
	if _, err := GenerateScanTableXLSX("Лист", nil, nil, nil); err == nil {
		t.Fatal("пустая таблица должна возвращать ошибку")
	}
}
