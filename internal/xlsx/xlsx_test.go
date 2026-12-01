package xlsx_test

import (
	"archive/zip"
	"bytes"
	"encoding/xml"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/slchumak75-sketch/Ostatki-2/internal/forecast"
	"github.com/slchumak75-sketch/Ostatki-2/internal/model"
	"github.com/slchumak75-sketch/Ostatki-2/internal/xlsx"
)

func TestParseFlexibleFloatAndPeriodHeaders(t *testing.T) {
	if got := xlsx.ParseFlexibleFloat("7.00\n9.72"); got != 9.72 {
		t.Fatalf("expected multiline batch price 9.72, got %v", got)
	}
	if got := xlsx.ParseFlexibleFloat("16.00\n22.14"); got != 22.14 {
		t.Fatalf("expected 22.14, got %v", got)
	}
	if y, m, ok := xlsx.ParsePeriodHeader("Октябрь 2026 г."); !ok || y != 2026 || m != 10 {
		t.Fatalf("unexpected period parse: %d-%d (%v)", y, m, ok)
	}
	if y, m, ok := xlsx.ParsePeriodHeader("03.2025"); !ok || y != 2025 || m != 3 {
		t.Fatalf("unexpected numeric period parse: %d-%d (%v)", y, m, ok)
	}
}

func TestReadAndWriteRealRepositoryWorkbookLossless(t *testing.T) {
	repoFile := filepath.Join("..", "..", "Ведомость с периодом ОК (1).xlsx")
	wb, raw, err := xlsx.ReadFile(repoFile)
	if err != nil {
		t.Fatalf("ReadFile failed: %v", err)
	}

	if len(wb.Items) != 1850 {
		t.Fatalf("expected 1850 items, got %d", len(wb.Items))
	}
	if len(wb.Periods) != 37 {
		t.Fatalf("expected 37 monthly columns, got %d", len(wb.Periods))
	}
	if wb.HeaderRow != 7 || wb.OrderCol != 8 {
		t.Fatalf("expected HeaderRow=7 OrderCol=8, got %d, %d", wb.HeaderRow, wb.OrderCol)
	}
	if wb.CreatedDate != "2026-10-19" {
		t.Fatalf("expected CreatedDate=2026-10-19, got %q", wb.CreatedDate)
	}

	// Проверка точного чтения Склада, Группы, Артикула и чистого Наименования номенклатуры из исходного Excel
	nonEmptySKU := 0
	var row13 *model.RawItem
	for i := range wb.Items {
		if wb.Items[i].SKU != "" {
			nonEmptySKU++
		}
		if wb.Items[i].ExcelRow == 13 {
			row13 = &wb.Items[i]
		}
	}
	if nonEmptySKU != 197 {
		t.Fatalf("expected 197 non-empty SKU values from source Excel, got %d", nonEmptySKU)
	}
	if row13 == nil || row13.Warehouse != "Склад Кореличи" || row13.Group != "2 краски растворители" || row13.SKU != "0242345" || row13.Name != "Ацетон техн.1,0л." {
		t.Fatalf("unexpected row 13 fields: %+v", row13)
	}

	rep := forecast.Calculate(wb, model.DefaultParams(), map[int]int{8: 15})
	orders := forecast.ExtractOrdersMap(rep)

	written, err := xlsx.WriteOrderColumnLossless(raw, wb.HeaderRow, wb.OrderCol, "К закупкам", orders, true)
	if err != nil {
		t.Fatalf("WriteOrderColumnLossless failed: %v", err)
	}

	// Повторное чтение записанного файла и проверка 100% совпадения столбца 8 и сохранности drawing1.xml
	reRead, err := xlsx.ParseBytes(written, "test.xlsx")
	if err != nil {
		t.Fatalf("re-parse failed: %v", err)
	}
	if reRead.OrderHeader != "К закупкам" {
		t.Fatalf("expected header 'К закупкам', got %q", reRead.OrderHeader)
	}
	for _, it := range reRead.Items {
		if it.ExistingOrder == nil {
			t.Fatalf("row %d has nil ExistingOrder", it.ExcelRow)
		}
		if int(*it.ExistingOrder) != orders[it.ExcelRow] {
			t.Fatalf("row %d mismatch: got %v want %d", it.ExcelRow, *it.ExistingOrder, orders[it.ExcelRow])
		}
	}

	writtenTwice, err := xlsx.WriteOrderColumnLossless(written, reRead.HeaderRow, reRead.OrderCol, "К закупкам", orders, false)
	if err != nil {
		t.Fatalf("second WriteOrderColumnLossless failed: %v", err)
	}
	zr, err := zip.NewReader(bytes.NewReader(writtenTwice), int64(len(writtenTwice)))
	if err != nil {
		t.Fatalf("zip read failed: %v", err)
	}
	hasDrawing := false
	for _, f := range zr.File {
		if f.Name == "xl/drawings/drawing1.xml" {
			hasDrawing = true
		}
	}
	if !hasDrawing {
		t.Fatalf("expected xl/drawings/drawing1.xml (1C buttons) to be preserved lossless")
	}

	// Проверка генерации 4-листового отчёта поставщикам (без листа сравнения с Вариантом 1)
	supReport, err := xlsx.GenerateSupplierOrdersXLSX(rep, "", "")
	if err != nil || len(supReport) < 1000 {
		t.Fatalf("GenerateSupplierOrdersXLSX failed: err=%v size=%d", err, len(supReport))
	}
	szr, err := zip.NewReader(bytes.NewReader(supReport), int64(len(supReport)))
	if err != nil {
		t.Fatalf("zip read supReport failed: %v", err)
	}
	for _, f := range szr.File {
		if f.Name == "xl/worksheets/sheet5.xml" {
			t.Fatalf("sheet5.xml (Variant 1 comparison) must be excluded from Variant 2 workbook")
		}
	}

	// Проверка индивидуального заказа поставщику (5 столбцов: Склад, Артикул, Номенклатура, Ед., Заказ — без цветовой заливки)
	dt := time.Date(2026, time.October, 20, 12, 0, 0, 0, time.UTC)
	gotName := xlsx.FormatSupplierOrderFilename("Склад Кореличи", `ООО "ГолдДекор"`, dt)
	// Батч-30: названия складов в выгрузке заказа заменяются на названия организаций.
	wantName := "Мирсититорг, ООО «ГолдДекор», 20.10.2026.xlsx"
	if gotName != wantName {
		t.Fatalf("FormatSupplierOrderFilename mismatch: got %q want %q", gotName, wantName)
	}

	singleOrder, err := xlsx.GenerateSingleSupplierOrderXLSX(rep, "Склад Кореличи", `ООО "ГолдДекор"`)
	if err != nil || len(singleOrder) < 800 {
		t.Fatalf("GenerateSingleSupplierOrderXLSX failed: err=%v len=%d", err, len(singleOrder))
	}
	ozr, err := zip.NewReader(bytes.NewReader(singleOrder), int64(len(singleOrder)))
	if err != nil {
		t.Fatalf("zip read singleOrder failed: %v", err)
	}
	for _, f := range ozr.File {
		if f.Name == "xl/styles.xml" {
			rc, _ := f.Open()
			rawXML, _ := io.ReadAll(rc)
			_ = rc.Close()
			stylesStr := string(rawXML)
			if strings.Contains(stylesStr, `patternType="solid"`) || strings.Contains(stylesStr, "<fgColor") {
				t.Fatalf("single supplier order styles.xml must NOT contain colored cell fills, got: %s", stylesStr)
			}
		}
		if f.Name == "xl/worksheets/sheet1.xml" {
			rc, _ := f.Open()
			rawXML, _ := io.ReadAll(rc)
			_ = rc.Close()
			xmlStr := string(rawXML)
			for _, colHdr := range []string{
				`<c r="A1" s="1" t="inlineStr"><is><t xml:space="preserve">Наименование склада</t></is></c>`,
				`<c r="B1" s="1" t="inlineStr"><is><t xml:space="preserve">Артикул</t></is></c>`,
				`<c r="C1" s="1" t="inlineStr"><is><t xml:space="preserve">Номенклатура</t></is></c>`,
				`<c r="D1" s="1" t="inlineStr"><is><t xml:space="preserve">Ед.</t></is></c>`,
				`<c r="G1" s="1" t="inlineStr"><is><t xml:space="preserve">Заказ</t></is></c>`,
				`<c r="D2" s="4" t="inlineStr"><is><t xml:space="preserve">шт.</t></is></c>`,
			} {
				if !strings.Contains(xmlStr, colHdr) {
					t.Fatalf("single supplier order sheet1.xml missing expected cell: %s", colHdr)
				}
			}
			if strings.Contains(xmlStr, `r="H1"`) {
				t.Fatalf("single supplier order must contain strictly 7 columns (A..G), found H1")
			}
		}
	}

	// Проверка формирования имени и полного сохранения/восстановления базы («<Склад>, Ведомость сохраненная, <ДД.ММ.ГГГГ>.xlsx»)
	saveDate := time.Date(2026, time.October, 22, 15, 30, 0, 0, time.UTC)
	if got := xlsx.FormatSavedDatabaseFilename("Склад Мир", saveDate); got != "Ведомость сохранена, 22.10.2026.xlsx" {
		t.Fatalf("FormatSavedDatabaseFilename mismatch: got %q", got)
	}
	if got := xlsx.FormatSavedDatabaseFilename("", saveDate); got != "Ведомость сохранена, 22.10.2026.xlsx" {
		t.Fatalf("FormatSavedDatabaseFilename empty warehouse fallback mismatch: got %q", got)
	}

	defParams := model.DefaultParams()
	selRow := 12
	snap := &model.SavedDatabaseSnapshot{
		Version:                 1,
		SavedAt:                 "22.10.2026 15:30:00",
		SavedFileName:           "Склад Кореличи, Ведомость сохраненная, 22.10.2026.xlsx",
		SourceFileName:          "Ведомость с периодом ОК (1).xlsx",
		WarehouseLabel:          "Склад Кореличи",
		Params:                  defParams,
		Overrides:               map[int]int{8: 25, 12: 7},
		SupplierSelectionActive: true,
		SelectedSuppliers:       []string{`ООО "ГолдДекор"`},
		UI: model.SavedUIState{
			StaryoMode:       true,
			StaryoRows:       []int{8, 12},
			HidePlusSku:      true,
			ActiveTab:        "table",
			ActivePreset:     "short",
			ParamsExpanded:   true,
			SelectedExcelRow: &selRow,
			SortKey:          "closingStock",
			SortDir:          "asc",
			FltWarehouse:     "Склад Кореличи",
			FltRating:        "5",
			FltStatus:        "order",
			SearchSku:        "10",
			SearchName:       "кабель",
			TableColWidths:   []int{110, 140, 90, 260, 48, 70, 36, 70, 75, 75, 80, 75, 75, 85, 180},
			ScrollY:          320,
		},
	}

	savedBytes1, err := xlsx.BuildSavedDatabaseXLSX(raw, wb.HeaderRow, wb.OrderCol, defParams.ColumnHeader, orders, true, snap)
	if err != nil {
		t.Fatalf("BuildSavedDatabaseXLSX #1 failed: %v", err)
	}
	// Повторная перезапись поверх уже сохранённого .xlsx не должна дублировать Extension="json"
	savedBytes2, err := xlsx.BuildSavedDatabaseXLSX(savedBytes1, wb.HeaderRow, wb.OrderCol, defParams.ColumnHeader, orders, true, snap)
	if err != nil {
		t.Fatalf("BuildSavedDatabaseXLSX #2 overwrite failed: %v", err)
	}

	tmpSavedPath := filepath.Join(t.TempDir(), snap.SavedFileName)
	if err := os.WriteFile(tmpSavedPath, savedBytes2, 0o644); err != nil {
		t.Fatalf("write saved db file: %v", err)
	}

	diskMeta, err := xlsx.ReadSavedDatabaseMetadataFromFile(tmpSavedPath)
	if err != nil || diskMeta == nil {
		t.Fatalf("ReadSavedDatabaseMetadataFromFile failed: err=%v meta=%v", err, diskMeta)
	}
	if diskMeta.SavedFileName != snap.SavedFileName || diskMeta.UI.FltWarehouse != "Склад Кореличи" || len(diskMeta.UI.StaryoRows) != 2 {
		t.Fatalf("unexpected disk metadata: %+v", diskMeta)
	}

	extracted, err := xlsx.ExtractSavedDatabaseSnapshot(savedBytes2)
	if err != nil || extracted == nil {
		t.Fatalf("ExtractSavedDatabaseSnapshot failed: err=%v snap=%v", err, extracted)
	}
	if extracted.Overrides[8] != 25 || extracted.Overrides[12] != 7 || !extracted.UI.HidePlusSku || extracted.UI.ScrollY != 320 {
		t.Fatalf("unexpected extracted snapshot: %+v", extracted)
	}
}

func TestWriteTextColumnLossless(t *testing.T) {
	repoFile := filepath.Join("..", "..", "Ведомость с периодом ОК (1).xlsx")
	wb, raw, err := xlsx.ReadFile(repoFile)
	if err != nil { t.Fatalf("ReadFile failed: %v", err) }
	if wb.NameCol <= 0 { t.Fatalf("expected detected nomenclature column, got %d", wb.NameCol) }
	// Use a row well away from the start: regressions that confuse a visible
	// index with the worksheet row can otherwise look correct on the first row.
	targetIndex := len(wb.Items) / 2
	row := wb.Items[targetIndex].ExcelRow
	originalNames := make(map[int]string, len(wb.Items))
	for _, item := range wb.Items { originalNames[item.ExcelRow] = item.Name }
	want := `Новая & <номенклатура> "тест"`
	updated, err := xlsx.WriteTextColumnLossless(raw, wb.NameCol, map[int]string{row: want})
	if err != nil { t.Fatalf("WriteTextColumnLossless failed: %v", err) }
	gotWB, err := xlsx.ParseBytes(updated, "edited.xlsx")
	if err != nil { t.Fatalf("re-parse failed: %v", err) }
	idx := findItemByExcelRow(gotWB.Items, row)
	if idx < 0 { t.Fatalf("edited row %d is missing after round trip", row) }
	if gotWB.Items[idx].Name != want { t.Fatalf("edited name mismatch: got %q want %q", gotWB.Items[idx].Name, want) }
	for _, item := range gotWB.Items {
		if item.ExcelRow == row { continue }
		if item.Name != originalNames[item.ExcelRow] {
			t.Fatalf("editing Excel row %d changed row %d: got %q want %q", row, item.ExcelRow, item.Name, originalNames[item.ExcelRow])
		}
	}

	cleared, err := xlsx.WriteTextColumnLossless(updated, wb.NameCol, map[int]string{row: ""})
	if err != nil { t.Fatalf("clearing a text cell failed: %v", err) }
	clearedWB, err := xlsx.ParseBytes(cleared, "cleared.xlsx")
	if err != nil { t.Fatalf("re-parse cleared workbook failed: %v", err) }
	idx = findItemByExcelRow(clearedWB.Items, row)
	if idx < 0 || clearedWB.Items[idx].Name != "" { t.Fatalf("expected cleared name for row %d, got %+v", row, clearedWB.Items[idx]) }

	if _, err := xlsx.WriteTextColumnLossless(raw, wb.NameCol, map[int]string{999999: "missing"}); err == nil {
		t.Fatal("expected a missing workbook row to be rejected")
	}
}

func findItemByExcelRow(items []model.RawItem, row int) int {
	for i := range items { if items[i].ExcelRow == row { return i } }
	return -1
}

func TestParseBytesRejectsLegacyXls(t *testing.T) {
	ole := []byte{0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1, 0x00, 0x00}
	_, err := xlsx.ParseBytes(ole, "Ведомость 08.11.2026.xls")
	if err == nil {
		t.Fatal("expected error for legacy .xls payload")
	}
	msg := err.Error()
	if !strings.Contains(msg, ".xls") || !strings.Contains(msg, ".xlsx") {
		t.Fatalf("error must explain the .xls → .xlsx conversion, got: %v", err)
	}
	// Не-OLE мусор по-прежнему даёт общую ошибку архива
	if _, err := xlsx.ParseBytes([]byte("not a zip at all"), "broken.xlsx"); err == nil || !strings.Contains(err.Error(), "ZIP") {
		t.Fatalf("expected generic zip error, got: %v", err)
	}
}

// Регрессия (батч-29): выгрузка «заказа поставщику» содержала XML-запрещённые
// управляющие символы из названий номенклатуры 1С — Excel открывал файл только
// через «восстановление содержимого». Текст должен чиститься и в читалке, и в писателе.
func TestSupplierOrderXLSXRejectsIllegalXMLChars(t *testing.T) {
	hostile := "Кабель \x00ВВГ-П\x0B 2*1,5 \x1F«Бел&<Адмирал»\r\nряд"
	rep := &model.CalculationReport{Items: []model.CalculatedItem{{
		RawItem: model.RawItem{
			Warehouse: hostile, SKU: "арт\x0C1", Name: hostile, Supplier: "ООО «БелАдмиралСтрой»",
			ClosingStock: 199.86,
		},
		SumSalesLast12M: 1121,
		FinalOrderQty:   30,
	}}}
	for _, gen := range []struct {
		name string
		fn   func() ([]byte, error)
	}{
		{"single-supplier", func() ([]byte, error) {
			return xlsx.GenerateSingleSupplierOrderXLSX(rep, hostile, "ООО «БелАдмиралСтрой»")
		}},
		{"staryo", func() ([]byte, error) { return xlsx.GenerateStaryoExportXLSX(rep.Items) }},
	} {
		raw, err := gen.fn()
		if err != nil {
			t.Fatalf("%s: %v", gen.name, err)
		}
		zr, err := zip.NewReader(bytes.NewReader(raw), int64(len(raw)))
		if err != nil {
			t.Fatalf("%s: zip: %v", gen.name, err)
		}
		for _, f := range zr.File {
			rc, err := f.Open()
			if err != nil {
				t.Fatalf("%s/%s: %v", gen.name, f.Name, err)
			}
			data, err := io.ReadAll(rc)
			_ = rc.Close()
			if err != nil {
				t.Fatalf("%s/%s: %v", gen.name, f.Name, err)
			}
			if strings.HasSuffix(f.Name, ".xml") || strings.HasSuffix(f.Name, ".rels") {
				dec := xml.NewDecoder(bytes.NewReader(data))
				for {
					_, err := dec.Token()
					if err == io.EOF {
						break
					}
					if err != nil {
						t.Fatalf("%s/%s: некорректный XML: %v", gen.name, f.Name, err)
					}
				}
			}
			for _, r := range string(data) {
				if r < 0x20 && r != '\t' && r != '\n' && r != '\r' {
					t.Fatalf("%s/%s: XML-запрещённый символ U+%04X в выгрузке", gen.name, f.Name, r)
				}
			}
		}
	}
	// Читалка тоже обязана чистить: текст из sharedStrings не несёт управляющих символов
	if got := xlsx.SanitizeXMLTextForTest("a\x00b\x0Bc\x1Fd"); got != "abcd" {
		t.Fatalf("sanitizeXMLText: %q", got)
	}
}

// Регрессия (батч-30): 1) в выгрузке «Заказ поставщику» внутренние названия
// складов заменяются на названия организаций — и в таблице, и в имени файла;
// 2) ZIP-контейнер не содержит записей с data descriptor (флаг 0x8) — на них
// Excel 2010/2013 запускал «проверку на уровне файла» с восстановлением.
func TestSupplierOrderWarehouseRenameAndZipLayout(t *testing.T) {
	rep := &model.CalculationReport{Items: []model.CalculatedItem{
		{RawItem: model.RawItem{Warehouse: "Склад Кореличи", SKU: "1", Name: "Т1", Supplier: "ООО «БелАдмиралСтрой»", ClosingStock: 199.86}, SumSalesLast12M: 10, FinalOrderQty: 5},
		{RawItem: model.RawItem{Warehouse: "Склад Мир", SKU: "2", Name: "Т2", Supplier: "ООО «БелАдмиралСтрой»", ClosingStock: 74}, SumSalesLast12M: 20, FinalOrderQty: 7},
	}}
	raw, err := xlsx.GenerateSingleSupplierOrderXLSX(rep, "", "ООО «БелАдмиралСтрой»")
	if err != nil {
		t.Fatal(err)
	}
	name := xlsx.FormatSupplierOrderFilename("Склад Мир", "ООО «БелАдмиралСтрой»", time.Date(2026, 11, 10, 0, 0, 0, 0, time.UTC))
	if !strings.Contains(name, "Мирстроймаркет") || strings.Contains(name, "Склад Мир") {
		t.Fatalf("имя файла должно использовать «Мирстроймаркет»: %q", name)
	}
	zr, err := zip.NewReader(bytes.NewReader(raw), int64(len(raw)))
	if err != nil {
		t.Fatal(err)
	}
	var all strings.Builder
	for _, f := range zr.File {
		if f.Flags&0x8 != 0 {
			t.Fatalf("%s: запись с data descriptor (флаг 0x8) — Excel восстанавливает файл", f.Name)
		}
		// «version needed to extract» в локальном заголовке: CreateRaw оставляет 0,
		// Excel 2010/2013 считает такой файл повреждённым. Допустимы 10/20/45.
		if vneed := uint16(f.ReaderVersion); vneed == 0 {
			t.Fatalf("%s: version needed = 0 — Excel считает файл повреждённым", f.Name)
		}
		rc, err := f.Open()
		if err != nil {
			t.Fatal(err)
		}
		data, err := io.ReadAll(rc)
		_ = rc.Close()
		if err != nil {
			t.Fatal(err)
		}
		all.Write(data)
	}
	for _, bad := range []string{"Склад Кореличи", "Склад Мир"} {
		if strings.Contains(all.String(), bad) {
			t.Fatalf("в выгрузке осталось %q", bad)
		}
	}
	for _, good := range []string{"Мирсититорг", "Мирстроймаркет"} {
		if !strings.Contains(all.String(), good) {
			t.Fatalf("в выгрузке нет %q", good)
		}
	}
}

// Батч-74: Excel предлагал «восстановить содержимое» именно на заказе
// поставщику: в [Content_Types].xml тип части связей пакета был записан
// с точкой (openxmlformats.package.relationships) вместо нормативного
// дефиса (openxmlformats-package.relationships). Плюс переименование
// склада в организацию должно срабатывать при любом написании склада.
func TestSupplierOrderContentTypesAndWarehouseNames(t *testing.T) {
	rep := &model.CalculationReport{Items: []model.CalculatedItem{
		{RawItem: model.RawItem{Warehouse: "Склад Мир", SKU: "1", Name: "Т1", Supplier: "ИТУП «Элсви»", ClosingStock: 0}, SumSalesLast12M: 3, FinalOrderQty: 100},
	}}
	raw, err := xlsx.GenerateSingleSupplierOrderXLSXEx(rep, "Склад Мир", "ИТУП «Элсви»", false)
	if err != nil {
		t.Fatal(err)
	}
	zr, err := zip.NewReader(bytes.NewReader(raw), int64(len(raw)))
	if err != nil {
		t.Fatal(err)
	}
	var contentTypes, sheet string
	for _, f := range zr.File {
		rc, err := f.Open()
		if err != nil {
			t.Fatal(err)
		}
		data, err := io.ReadAll(rc)
		_ = rc.Close()
		if err != nil {
			t.Fatal(err)
		}
		switch f.Name {
		case "[Content_Types].xml":
			contentTypes = string(data)
		case "xl/worksheets/sheet1.xml":
			sheet = string(data)
		}
	}
	if !strings.Contains(contentTypes, "application/vnd.openxmlformats-package.relationships+xml") {
		t.Fatalf("нет нормативного типа части связей: %s", contentTypes)
	}
	if strings.Contains(contentTypes, "openxmlformats.package.relationships") {
		t.Fatalf("остался битый тип части связей (точка вместо дефиса): %s", contentTypes)
	}
	if !strings.Contains(sheet, "<dimension ref=\"A1:E2\"/>") {
		t.Fatalf("нет dimension листа: %s", sheet)
	}
	for _, wh := range []string{"Склад Мир", "Склад Мир", "склад мир", "Мир"} {
		name := xlsx.FormatSupplierOrderFilename(wh, "ИТУП «Элсви»", time.Date(2026, 11, 22, 0, 0, 0, 0, time.UTC))
		if !strings.HasPrefix(name, "Мирстроймаркет, ") {
			t.Fatalf("склад %q: имя файла %q", wh, name)
		}
	}
	if name := xlsx.FormatSupplierOrderFilename("Склад  Кореличи", "Поставщик", time.Date(2026, 11, 22, 0, 0, 0, 0, time.UTC)); !strings.HasPrefix(name, "Мирсититорг, ") {
		t.Fatalf("двойной пробел в складе: имя файла %q", name)
	}
}
