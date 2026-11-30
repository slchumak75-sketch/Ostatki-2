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
			{"Мир", "Краска белая 1л (копия)", "13"},
			{"Мир", "Клей", "текст вместо числа"},
			{"Мир", "Клей (копия)", "14"},
		},
		map[int]bool{2: true})
	if err != nil {
		t.Fatal(err)
	}
	zr, err := zip.NewReader(bytes.NewReader(raw), int64(len(raw)))
	if err != nil {
		t.Fatal(err)
	}
	var sheet, workbook, styles string
	for _, f := range zr.File {
		r, _ := f.Open()
		data, _ := io.ReadAll(r)
		r.Close()
		switch f.Name {
		case "xl/worksheets/sheet1.xml":
			sheet = string(data)
		case "xl/workbook.xml":
			workbook = string(data)
		case "xl/styles.xml":
			styles = string(data)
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
	if !strings.Contains(sheet, `ref="A1:C5"`) {
		t.Fatalf("нет автофильтра A1:C5: %s", sheet)
	}
	// Каждая пара занимает две строки и заливается одинаковым светлым цветом;
	// соседняя пара получает следующий цвет «зебры», включая числовые ячейки.
	for _, want := range []string{`r="A2" s="5"`, `r="A3" s="5"`, `r="A4" s="6"`, `r="A5" s="6"`, `r="C2" s="7"`, `r="C3" s="7"`, `r="C4" s="6"`, `r="C5" s="8"`} {
		if !strings.Contains(sheet, want) {
			t.Fatalf("пара не окрашена как единый светлый блок (%s): %s", want, sheet)
		}
	}
	if !strings.Contains(styles, `rgb="FFF2F7FC"`) || !strings.Contains(styles, `rgb="FFFFF8E8"`) {
		t.Fatalf("не найдены две мягкие заливки для zebra-пар: %s", styles)
	}
	if _, err := GenerateScanTableXLSX("Лист", nil, nil, nil); err == nil {
		t.Fatal("пустая таблица должна возвращать ошибку")
	}
}
