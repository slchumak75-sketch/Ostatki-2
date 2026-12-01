package xlsx

import (
	"archive/zip"
	"bytes"
	"fmt"
	"html"
	"io"
	"math"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/slchumak75-sketch/Ostatki-2/internal/model"
)

var (
	sstCountRe  = regexp.MustCompile(`\bcount="(\d+)"`)
	sstUniqueRe = regexp.MustCompile(`\buniqueCount="(\d+)"`)
	dimensionRe = regexp.MustCompile(`<dimension ref="([A-Z]+)(\d+):([A-Z]+)(\d+)"\s*/?>`)
)

// WriteOrderColumnLossless записывает заголовок и расчётные значения столбца 8 ("К закупкам")
// в копию исходного .xlsx с 100% сохранением форматирования, палитры 1С и графических объектов.
func WriteOrderColumnLossless(
	rawXLSX []byte,
	headerRow int,
	orderCol int,
	headerText string,
	ordersByRow map[int]int,
	writeZeroValues bool,
) ([]byte, error) {
	zr, err := zip.NewReader(bytes.NewReader(rawXLSX), int64(len(rawXLSX)))
	if err != nil {
		return nil, fmt.Errorf("чтение исходного XLSX: %w", err)
	}

	files := make(map[string]*zip.File, len(zr.File))
	for _, f := range zr.File {
		files[f.Name] = f
	}
	_, sheetPath, err := resolveFirstSheet(files)
	if err != nil {
		return nil, err
	}

	if strings.TrimSpace(headerText) == "" {
		headerText = "К закупкам"
	}

	// 1. Обновление sharedStrings.xml (добавление заголовка "К закупкам", если его ещё нет)
	existingStrings, err := readSharedStrings(files["xl/sharedStrings.xml"])
	if err != nil {
		return nil, err
	}
	headerSSID := -1
	for i, s := range existingStrings {
		if s == headerText {
			headerSSID = i
			break
		}
	}

	var updatedSST []byte
	if ssFile := files["xl/sharedStrings.xml"]; ssFile != nil && headerSSID < 0 {
		rawSST, err := readZipEntry(ssFile)
		if err != nil {
			return nil, err
		}
		headerSSID = len(existingStrings)
		updatedSST = appendSharedStringXML(rawSST, headerText)
	}

	// 2. Хирургическое обновление целевого столбца (H / orderCol) в sheet1.xml
	sheetFile := files[sheetPath]
	if sheetFile == nil {
		return nil, fmt.Errorf("не найден лист %s", sheetPath)
	}
	rawSheet, err := readZipEntry(sheetFile)
	if err != nil {
		return nil, err
	}
	updatedSheet := patchWorksheetColumn(rawSheet, headerRow, orderCol, headerSSID, headerText, ordersByRow, writeZeroValues)

	// 3. Пересборка ZIP-архива с побайтовым сохранением всех остальных файлов
	var outBuf bytes.Buffer
	outBuf.Grow(len(rawXLSX) + 65536)
	zw := zip.NewWriter(&outBuf)

	for _, f := range zr.File {
		var data []byte
		switch f.Name {
		case "xl/sharedStrings.xml":
			if updatedSST != nil {
				data = updatedSST
			}
		case sheetPath:
			data = updatedSheet
		}
		if data == nil {
			var err error
			data, err = readZipEntry(f)
			if err != nil {
				return nil, err
			}
		}
		if err := addZipPart(zw, f.Name, data); err != nil {
			return nil, err
		}
	}

	if err := zw.Close(); err != nil {
		return nil, err
	}
	return outBuf.Bytes(), nil
}

// WriteTextColumnLossless updates only selected text cells in the first worksheet,
// keeping the original ZIP parts, cell styles, drawings and workbook formatting.
func WriteTextColumnLossless(rawXLSX []byte, targetCol int, valuesByRow map[int]string) ([]byte, error) {
	if len(valuesByRow) == 0 {
		return rawXLSX, nil
	}
	zr, err := zip.NewReader(bytes.NewReader(rawXLSX), int64(len(rawXLSX)))
	if err != nil {
		return nil, fmt.Errorf("чтение исходного XLSX: %w", err)
	}
	files := make(map[string]*zip.File, len(zr.File))
	for _, f := range zr.File {
		files[f.Name] = f
	}
	_, sheetPath, err := resolveFirstSheet(files)
	if err != nil {
		return nil, err
	}
	sheetFile := files[sheetPath]
	if sheetFile == nil {
		return nil, fmt.Errorf("не найден лист %s", sheetPath)
	}
	rawSheet, err := readZipEntry(sheetFile)
	if err != nil {
		return nil, err
	}
	updatedSheet, removedSharedStrings, err := patchWorksheetTextColumn(rawSheet, targetCol, valuesByRow)
	if err != nil {
		return nil, err
	}
	var updatedSST []byte
	if removedSharedStrings > 0 && files["xl/sharedStrings.xml"] != nil {
		rawSST, err := readZipEntry(files["xl/sharedStrings.xml"])
		if err != nil { return nil, err }
		updatedSST = decrementSharedStringCount(rawSST, removedSharedStrings)
	}
	var out bytes.Buffer
	out.Grow(len(rawXLSX) + 1024)
	zw := zip.NewWriter(&out)
	for _, f := range zr.File {
		var data []byte
		switch f.Name {
		case sheetPath:
			data = updatedSheet
		case "xl/sharedStrings.xml":
			if updatedSST != nil { data = updatedSST }
		}
		if data == nil {
			data, err = readZipEntry(f)
			if err != nil { return nil, err }
		}
		if err := addZipPart(zw, f.Name, data); err != nil {
			return nil, err
		}
	}
	if err := zw.Close(); err != nil {
		return nil, err
	}
	return out.Bytes(), nil
}

func patchWorksheetTextColumn(rawSheet []byte, targetCol int, valuesByRow map[int]string) ([]byte, int, error) {
	if targetCol <= 0 {
		return nil, 0, fmt.Errorf("неверный номер столбца номенклатуры")
	}
	src := string(rawSheet)
	col := ColIndexToLetters(targetCol)
	var out strings.Builder
	out.Grow(len(src) + len(valuesByRow)*64)
	pending := make(map[int]bool, len(valuesByRow))
	for row := range valuesByRow { pending[row] = true }
	cursor := 0
	removedSharedStrings := 0
	for {
		rel := strings.Index(src[cursor:], "<row ")
		if rel < 0 { out.WriteString(src[cursor:]); break }
		start := cursor + rel
		openEndRel := strings.IndexByte(src[start:], '>')
		if openEndRel < 0 { out.WriteString(src[cursor:]); break }
		openEnd := start + openEndRel + 1
		rowOpen := src[start:openEnd]
		rowNum, _ := strconv.Atoi(extractAttrFast(rowOpen, "r"))
		if strings.HasSuffix(rowOpen, "/>" ) { out.WriteString(src[cursor:openEnd]); cursor=openEnd; continue }
		closeRel := strings.Index(src[openEnd:], "</row>")
		if closeRel < 0 { out.WriteString(src[cursor:]); break }
		bodyEnd := openEnd + closeRel
		end := bodyEnd + len("</row>")
		value, wanted := valuesByRow[rowNum]
		if !wanted {
			out.WriteString(src[cursor:end]); cursor=end; continue
		}
		body := src[openEnd:bodyEnd]
		ref := col + strconv.Itoa(rowNum)
		cellStart := -1
		cellOpenEnd := -1
		cellEnd := -1
		for search := 0; search < len(body); {
			relCell := strings.Index(body[search:], "<c ")
			if relCell < 0 { break }
			cs := search + relCell
			openRel := strings.IndexByte(body[cs:], '>')
			if openRel < 0 { break }
			ce := cs + openRel + 1
			cellOpen := body[cs:ce]
			if extractAttrFast(cellOpen, "r") == ref {
				cellStart, cellOpenEnd = cs, ce
				if strings.HasSuffix(cellOpen, "/>" ) { cellEnd = ce } else if inner := strings.Index(body[ce:], "</c>"); inner >= 0 { cellEnd = ce + inner + len("</c>") }
				break
			}
			if strings.HasSuffix(cellOpen, "/>" ) { search = ce; continue }
			inner := strings.Index(body[ce:], "</c>")
			if inner < 0 { break }
			search = ce + inner + len("</c>")
		}
		if cellStart < 0 || cellEnd < 0 {
			return nil, 0, fmt.Errorf("не найдена ячейка %s для изменения номенклатуры", ref)
		}
		oldOpen := body[cellStart:cellOpenEnd]
		if extractAttrFast(oldOpen, "t") == "s" { removedSharedStrings++ }
		style := extractAttrFast(oldOpen, "s")
		styleAttr := ""
		if style != "" { styleAttr = ` s="` + style + `"` }
		preserve := ""
		if strings.TrimSpace(value) != value { preserve = ` xml:space="preserve"` }
		cell := `<c r="` + ref + `"` + styleAttr + ` t="inlineStr"><is><t` + preserve + `>` + html.EscapeString(value) + `</t></is></c>`
		out.WriteString(src[cursor:start])
		out.WriteString(rowOpen)
		out.WriteString(body[:cellStart]); out.WriteString(cell); out.WriteString(body[cellEnd:])
		out.WriteString("</row>")
		cursor=end
		delete(pending, rowNum)
	}
	if len(pending) > 0 {
		for row := range pending { return nil, 0, fmt.Errorf("строка %d не найдена в листе XLSX", row) }
	}
	return []byte(out.String()), removedSharedStrings, nil
}

func decrementSharedStringCount(raw []byte, amount int) []byte {
	if amount <= 0 { return raw }
	indices := sstCountRe.FindSubmatchIndex(raw)
	if len(indices) != 4 { return raw }
	count, err := strconv.Atoi(string(raw[indices[2]:indices[3]]))
	if err != nil { return raw }
	count -= amount
	if count < 0 { count = 0 }
	result := make([]byte, 0, len(raw)+8)
	result = append(result, raw[:indices[0]]...)
	result = append(result, `count="`...)
	result = strconv.AppendInt(result, int64(count), 10)
	result = append(result, '"')
	result = append(result, raw[indices[1]:]...)
	return result
}

// SaveOrderColumnToFile атомарно сохраняет заполненный .xlsx на диск.
func SaveOrderColumnToFile(
	outPath string,
	rawXLSX []byte,
	headerRow int,
	orderCol int,
	headerText string,
	ordersByRow map[int]int,
	writeZeroValues bool,
) error {
	outBytes, err := WriteOrderColumnLossless(rawXLSX, headerRow, orderCol, headerText, ordersByRow, writeZeroValues)
	if err != nil {
		return err
	}
	tmpPath := outPath + ".tmp"
	if err := os.WriteFile(tmpPath, outBytes, 0o644); err != nil {
		return fmt.Errorf("запись временного файла: %w", err)
	}
	if err := os.Rename(tmpPath, outPath); err != nil {
		_ = os.Remove(tmpPath)
		return os.WriteFile(outPath, outBytes, 0o644)
	}
	return nil
}

func readZipEntry(zf *zip.File) ([]byte, error) {
	rc, err := zf.Open()
	if err != nil {
		return nil, err
	}
	defer rc.Close()
	return io.ReadAll(rc)
}

func appendSharedStringXML(rawSST []byte, text string) []byte {
	s := string(rawSST)
	s = sstCountRe.ReplaceAllStringFunc(s, func(m string) string {
		sub := sstCountRe.FindStringSubmatch(m)
		n, _ := strconv.Atoi(sub[1])
		return fmt.Sprintf(`count="%d"`, n+1)
	})
	s = sstUniqueRe.ReplaceAllStringFunc(s, func(m string) string {
		sub := sstUniqueRe.FindStringSubmatch(m)
		n, _ := strconv.Atoi(sub[1])
		return fmt.Sprintf(`uniqueCount="%d"`, n+1)
	})
	preserve := ""
	if strings.TrimSpace(text) != text || strings.Contains(text, "\n") {
		preserve = ` xml:space="preserve"`
	}
	newSI := fmt.Sprintf(`<si><t%s>%s</t></si>`, preserve, html.EscapeString(text))
	idx := strings.LastIndex(s, "</sst>")
	if idx < 0 {
		return rawSST
	}
	return []byte(s[:idx] + newSI + s[idx:])
}

// patchWorksheetColumn за O(N) без тяжёлых регулярок проходит по <row r="...">...</row> и обновляет только ячейку целевого столбца.
func patchWorksheetColumn(
	rawSheet []byte,
	headerRow int,
	targetCol int,
	headerSSID int,
	headerText string,
	ordersByRow map[int]int,
	writeZeroValues bool,
) []byte {
	src := string(rawSheet)
	colPrefix := ColIndexToLetters(targetCol)

	// Батч-39: если столбец заказа лежит за пределами текущей области листа
	// (формат выгрузки 16.11.2026 — заказы пишутся в новый столбец после
	// последнего), расширяем <dimension>, иначе Excel может проигнорировать ячейки.
	if loc := dimensionRe.FindStringSubmatchIndex(src); loc != nil {
		endCol := LettersToColIndex(src[loc[6]:loc[7]])
		if endCol < targetCol {
			newRef := src[loc[2]:loc[3]] + src[loc[4]:loc[5]] + ":" + colPrefix + src[loc[8]:loc[9]]
			src = src[:loc[0]] + `<dimension ref="` + newRef + `"/>` + src[loc[1]:]
		}
	}

	var out strings.Builder
	out.Grow(len(src) + len(ordersByRow)*16)

	cursor := 0
	for {
		idxRow := strings.Index(src[cursor:], "<row ")
		if idxRow < 0 {
			out.WriteString(src[cursor:])
			break
		}
		rowStart := cursor + idxRow
		gtRel := strings.IndexByte(src[rowStart:], '>')
		if gtRel < 0 {
			out.WriteString(src[cursor:])
			break
		}
		rowOpenEnd := rowStart + gtRel + 1
		rowOpen := src[rowStart:rowOpenEnd]
		rNumStr := extractAttrFast(rowOpen, "r")
		rowNum, _ := strconv.Atoi(rNumStr)

		out.WriteString(src[cursor:rowStart])

		// Проверка самозакрывающейся строки <row .../>
		if strings.HasSuffix(rowOpen, "/>") {
			out.WriteString(rowOpen)
			cursor = rowOpenEnd
			continue
		}

		closeRel := strings.Index(src[rowOpenEnd:], "</row>")
		if closeRel < 0 {
			out.WriteString(src[rowStart:])
			break
		}
		rowBodyEnd := rowOpenEnd + closeRel
		rowCloseEnd := rowBodyEnd + len("</row>")

		isHeader := rowNum == headerRow
		qty, hasOrder := ordersByRow[rowNum]

		if !isHeader && !hasOrder {
			out.WriteString(src[rowStart:rowCloseEnd])
			cursor = rowCloseEnd
			continue
		}

		targetRef := colPrefix + rNumStr
		rowBody := src[rowOpenEnd:rowBodyEnd]

		out.WriteString(rowOpen)
		out.WriteString(rewriteCellInRowBodyFast(rowBody, targetCol, targetRef, isHeader, headerSSID, headerText, qty, writeZeroValues))
		out.WriteString("</row>")

		cursor = rowCloseEnd
	}

	return []byte(out.String())
}

func extractAttrFast(tagOpen, attrName string) string {
	needle := attrName + `="`
	pos := 0
	for {
		i := strings.Index(tagOpen[pos:], needle)
		if i < 0 {
			return ""
		}
		absIdx := pos + i
		if absIdx > 0 {
			prev := tagOpen[absIdx-1]
			if prev != ' ' && prev != '\t' && prev != '\n' && prev != '\r' {
				pos = absIdx + len(needle)
				continue
			}
		}
		valStart := absIdx + len(needle)
		qEnd := strings.IndexByte(tagOpen[valStart:], '"')
		if qEnd < 0 {
			return ""
		}
		return tagOpen[valStart : valStart+qEnd]
	}
}

func rewriteCellInRowBodyFast(
	rowBody string,
	targetCol int,
	targetRef string,
	isHeader bool,
	headerSSID int,
	headerText string,
	qty int,
	writeZeroValues bool,
) string {
	foundStart, foundEnd := -1, -1
	foundStyle := ""
	fallbackStyle := ""
	insertBeforeOffset := len(rowBody)

	pos := 0
	for {
		cRel := strings.Index(rowBody[pos:], "<c ")
		if cRel < 0 {
			break
		}
		cStart := pos + cRel
		gtRel := strings.IndexByte(rowBody[cStart:], '>')
		if gtRel < 0 {
			break
		}
		openEnd := cStart + gtRel + 1
		cOpen := rowBody[cStart:openEnd]
		var cEnd int
		if strings.HasSuffix(cOpen, "/>") {
			cEnd = openEnd
		} else {
			closeRel := strings.Index(rowBody[openEnd:], "</c>")
			if closeRel < 0 {
				break
			}
			cEnd = openEnd + closeRel + len("</c>")
		}

		ref := extractAttrFast(cOpen, "r")
		if sVal := extractAttrFast(cOpen, "s"); sVal != "" && fallbackStyle == "" {
			fallbackStyle = sVal
		}
		if ref != "" {
			cIdx := LettersToColIndex(ref)
			if cIdx == targetCol {
				foundStart = cStart
				foundEnd = cEnd
				foundStyle = extractAttrFast(cOpen, "s")
				break
			}
			if cIdx > targetCol && insertBeforeOffset == len(rowBody) {
				insertBeforeOffset = cStart
			}
		}
		pos = cEnd
	}

	styleAttr := ""
	if foundStart >= 0 && foundStyle != "" {
		styleAttr = ` s="` + foundStyle + `"`
	} else if fallbackStyle != "" {
		styleAttr = ` s="` + fallbackStyle + `"`
	}

	var replacement string
	if isHeader {
		if headerSSID >= 0 {
			replacement = fmt.Sprintf(`<c r="%s"%s t="s"><v>%d</v></c>`, targetRef, styleAttr, headerSSID)
		} else {
			replacement = fmt.Sprintf(`<c r="%s"%s t="inlineStr"><is><t>%s</t></is></c>`, targetRef, styleAttr, html.EscapeString(headerText))
		}
	} else {
		if qty == 0 && !writeZeroValues {
			replacement = fmt.Sprintf(`<c r="%s"%s/>`, targetRef, styleAttr)
		} else {
			replacement = fmt.Sprintf(`<c r="%s"%s><v>%d</v></c>`, targetRef, styleAttr, qty)
		}
	}

	if foundStart >= 0 {
		return rowBody[:foundStart] + replacement + rowBody[foundEnd:]
	}
	return rowBody[:insertBeforeOffset] + replacement + rowBody[insertBeforeOffset:]
}

// GenerateSupplierOrdersXLSX создаёт отдельный многолистовый Excel-отчёт для закупок и отправки поставщикам.
func GenerateSupplierOrdersXLSX(report *model.CalculationReport, filterWarehouse string, filterSupplier string) ([]byte, error) {
	// Собираем строки к заказу (> 0)
	var orderItems []model.CalculatedItem
	for _, it := range report.Items {
		if it.FinalOrderQty <= 0 {
			continue
		}
		if filterWarehouse != "" && it.Warehouse != filterWarehouse {
			continue
		}
		if filterSupplier != "" && it.Supplier != filterSupplier {
			continue
		}
		orderItems = append(orderItems, it)
	}

	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)

	addFile := func(name, content string) error {
		return addZipPart(zw, name, []byte(content))
	}

	if err := addFile("[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/worksheets/sheet3.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/worksheets/sheet4.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`); err != nil {
		return nil, err
	}

	if err := addFile("_rels/.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`); err != nil {
		return nil, err
	}

	if err := addFile("xl/_rels/workbook.xml.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet3.xml"/>
  <Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet4.xml"/>
  <Relationship Id="rId5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`); err != nil {
		return nil, err
	}

	if err := addFile("xl/workbook.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="К закупкам (Вариант 4)" sheetId="1" r:id="rId1"/>
    <sheet name="По поставщикам" sheetId="2" r:id="rId2"/>
    <sheet name="Сезонность и ABC-XYZ" sheetId="3" r:id="rId3"/>
    <sheet name="Неликвиды и избыток" sheetId="4" r:id="rId4"/>
  </sheets>
</workbook>`); err != nil {
		return nil, err
	}

	if err := addFile("xl/styles.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <numFmts count="2">
    <numFmt numFmtId="164" formatCode="#,##0.00"/>
    <numFmt numFmtId="165" formatCode="#,##0"/>
  </numFmts>
  <fonts count="4">
    <font><sz val="10"/><name val="Calibri"/></font>
    <font><b/><sz val="10"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>
    <font><b/><sz val="12"/><color rgb="FF0F172A"/><name val="Calibri"/></font>
    <font><b/><sz val="10"/><color rgb="FF0F172A"/><name val="Calibri"/></font>
  </fonts>
  <fills count="4">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF1E3A8A"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFEFF6FF"/></patternFill></fill>
  </fills>
  <borders count="2">
    <border><left/><right/><top/><bottom/><diagonal/></border>
    <border>
      <left style="thin"><color rgb="FFCBD5E1"/></left>
      <right style="thin"><color rgb="FFCBD5E1"/></right>
      <top style="thin"><color rgb="FFCBD5E1"/></top>
      <bottom style="thin"><color rgb="FFCBD5E1"/></bottom>
      <diagonal/>
    </border>
  </borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="7">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment vertical="center"/></xf>
    <xf numFmtId="165" fontId="3" fillId="3" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
    <xf numFmtId="164" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
    <xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/>
    <xf numFmtId="165" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
  </cellXfs>
  <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`); err != nil {
		return nil, err
	}

	// Лист 1: Детальный список к закупке
	var s1 strings.Builder
	s1.WriteString(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<cols>
  <col min="1" max="1" width="8" customWidth="1"/>
  <col min="2" max="2" width="18" customWidth="1"/>
  <col min="3" max="3" width="28" customWidth="1"/>
  <col min="4" max="4" width="22" customWidth="1"/>
  <col min="5" max="5" width="13" customWidth="1"/>
  <col min="6" max="6" width="44" customWidth="1"/>
  <col min="7" max="7" width="8" customWidth="1"/>
  <col min="8" max="8" width="12" customWidth="1"/>
  <col min="9" max="9" width="14" customWidth="1"/>
  <col min="10" max="10" width="14" customWidth="1"/>
  <col min="11" max="11" width="15" customWidth="1"/>
  <col min="12" max="12" width="18" customWidth="1"/>
  <col min="13" max="13" width="48" customWidth="1"/>
</cols><sheetData>`)

	titleText := fmt.Sprintf("Заявка на закупку (горизонт: %s — %s, %d+%d дн., страх. запас %.0f%%)",
		report.EffectiveStartDate, report.EffectiveEndDate, report.Params.HorizonDays, report.Params.LeadTimeDays, report.Params.SafetyStockPct)
	s1.WriteString(fmt.Sprintf(`<row r="1" ht="22" customHeight="1">%s</row>`, inlineStrCell("A1", 5, titleText)))

	headers1 := []string{
		"Стр. Excel", "Склад", "Поставщик", "Группа номенклатуры", "Артикул",
		"Номенклатура", "Ед.", "Остаток", "К закупкам", "Цена закуп.",
		"Сумма заказа", "Рейтинг", "Обоснование расчёта",
	}
	s1.WriteString(`<row r="3" ht="28" customHeight="1">`)
	for i, h := range headers1 {
		s1.WriteString(inlineStrCell(ColIndexToLetters(i+1)+"3", 1, h))
	}
	s1.WriteString(`</row>`)

	sumUnits := 0
	sumCost := 0.0
	for idx, it := range orderItems {
		r := idx + 4
		rs := strconv.Itoa(r)
		sumUnits += it.FinalOrderQty
		sumCost += it.OrderCost
		s1.WriteString(`<row r="` + rs + `" ht="20" customHeight="1">`)
		s1.WriteString(numCell("A"+rs, 6, float64(it.ExcelRow)))
		s1.WriteString(inlineStrCell("B"+rs, 2, it.Warehouse))
		s1.WriteString(inlineStrCell("C"+rs, 2, it.Supplier))
		s1.WriteString(inlineStrCell("D"+rs, 2, it.Group))
		s1.WriteString(inlineStrCell("E"+rs, 2, it.SKU))
		s1.WriteString(inlineStrCell("F"+rs, 2, it.Name))
		s1.WriteString(inlineStrCell("G"+rs, 2, "шт."))
		s1.WriteString(numCell("H"+rs, 6, it.ClosingStock))
		s1.WriteString(numCell("I"+rs, 3, float64(it.FinalOrderQty)))
		s1.WriteString(numCell("J"+rs, 4, it.PurchasePrice))
		s1.WriteString(numCell("K"+rs, 4, it.OrderCost))
		s1.WriteString(inlineStrCell("L"+rs, 2, it.SalesSegmentLabel))
		s1.WriteString(inlineStrCell("M"+rs, 2, it.Explanation))
		s1.WriteString(`</row>`)
	}
	totRow := len(orderItems) + 4
	trs := strconv.Itoa(totRow)
	s1.WriteString(`<row r="` + trs + `" ht="22" customHeight="1">`)
	s1.WriteString(inlineStrCell("F"+trs, 3, "ИТОГО ПО ЗАЯВКЕ:"))
	s1.WriteString(numCell("I"+trs, 3, float64(sumUnits)))
	s1.WriteString(numCell("K"+trs, 4, sumCost))
	s1.WriteString(`</row></sheetData>`)
	if len(orderItems) > 0 {
		s1.WriteString(fmt.Sprintf(`<autoFilter ref="A3:M%d"/>`, len(orderItems)+3))
	}
	s1.WriteString(`</worksheet>`)
	if err := addFile("xl/worksheets/sheet1.xml", s1.String()); err != nil {
		return nil, err
	}

	// Лист 2: Сводка по поставщикам в разрезе складов
	var s2 strings.Builder
	s2.WriteString(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<cols>
  <col min="1" max="1" width="20" customWidth="1"/>
  <col min="2" max="2" width="34" customWidth="1"/>
  <col min="3" max="6" width="18" customWidth="1"/>
  <col min="7" max="7" width="16" customWidth="1"/>
</cols><sheetData>`)
	s2.WriteString(`<row r="1" ht="26" customHeight="1">`)
	for i, h := range []string{"Склад", "Поставщик", "Всего SKU", "SKU к закупке", "Единиц к закупке", "Сумма закупки (руб.)", "Доля бюджета (%)"} {
		s2.WriteString(inlineStrCell(ColIndexToLetters(i+1)+"1", 1, h))
	}
	s2.WriteString(`</row>`)
	for i, sup := range report.Suppliers {
		r := strconv.Itoa(i + 2)
		s2.WriteString(`<row r="` + r + `" ht="20" customHeight="1">`)
		s2.WriteString(inlineStrCell("A"+r, 2, sup.Warehouse))
		s2.WriteString(inlineStrCell("B"+r, 2, sup.Supplier))
		s2.WriteString(numCell("C"+r, 6, float64(sup.TotalItems)))
		s2.WriteString(numCell("D"+r, 6, float64(sup.OrderItems)))
		s2.WriteString(numCell("E"+r, 3, float64(sup.TotalOrderQty)))
		s2.WriteString(numCell("F"+r, 4, sup.TotalOrderCost))
		s2.WriteString(numCell("G"+r, 4, sup.ShareOfBudget))
		s2.WriteString(`</row>`)
	}
	s2.WriteString(`</sheetData></worksheet>`)
	if err := addFile("xl/worksheets/sheet2.xml", s2.String()); err != nil {
		return nil, err
	}

	// Лист 3: Сезонные индексы групп
	var s3 strings.Builder
	s3.WriteString(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<cols>
  <col min="1" max="1" width="28" customWidth="1"/>
  <col min="2" max="13" width="11" customWidth="1"/>
</cols><sheetData>`)
	mNames := []string{"Группа номенклатуры", "Январь", "Февраль", "Март", "Апрель", "Май", "Июнь", "Июль", "Август", "Сентябрь", "Октябрь", "Ноябрь", "Декабрь"}
	s3.WriteString(`<row r="1" ht="26" customHeight="1">`)
	for i, h := range mNames {
		s3.WriteString(inlineStrCell(ColIndexToLetters(i+1)+"1", 1, h))
	}
	s3.WriteString(`</row>`)
	for i, g := range report.Groups {
		r := strconv.Itoa(i + 2)
		s3.WriteString(`<row r="` + r + `" ht="20" customHeight="1">`)
		s3.WriteString(inlineStrCell("A"+r, 2, g.Group))
		for m := 0; m < 12; m++ {
			s3.WriteString(numCell(ColIndexToLetters(m+2)+r, 4, g.MonthlyIndices[m]))
		}
		s3.WriteString(`</row>`)
	}
	s3.WriteString(`</sheetData></worksheet>`)
	if err := addFile("xl/worksheets/sheet3.xml", s3.String()); err != nil {
		return nil, err
	}

	// Лист 4: Неликвиды и сверхнормативный остаток (> 365 дней)
	var s4 strings.Builder
	s4.WriteString(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<cols>
  <col min="1" max="1" width="9" customWidth="1"/>
  <col min="2" max="4" width="22" customWidth="1"/>
  <col min="5" max="5" width="14" customWidth="1"/>
  <col min="6" max="6" width="44" customWidth="1"/>
  <col min="7" max="10" width="16" customWidth="1"/>
</cols><sheetData>`)
	s4.WriteString(`<row r="1" ht="26" customHeight="1">`)
	for i, h := range []string{"Стр. Excel", "Склад", "Поставщик", "Группа номенклатуры", "Артикул", "Номенклатура", "Продажи 12м", "Остаток", "Запас (дней)", "Заморожено (руб.)"} {
		s4.WriteString(inlineStrCell(ColIndexToLetters(i+1)+"1", 1, h))
	}
	s4.WriteString(`</row>`)
	ovRow := 2
	for _, it := range report.Items {
		if !it.IsOverstock {
			continue
		}
		if filterWarehouse != "" && it.Warehouse != filterWarehouse {
			continue
		}
		rs := strconv.Itoa(ovRow)
		ovRow++
		s4.WriteString(`<row r="` + rs + `" ht="20" customHeight="1">`)
		s4.WriteString(numCell("A"+rs, 6, float64(it.ExcelRow)))
		s4.WriteString(inlineStrCell("B"+rs, 2, it.Warehouse))
		s4.WriteString(inlineStrCell("C"+rs, 2, it.Supplier))
		s4.WriteString(inlineStrCell("D"+rs, 2, it.Group))
		s4.WriteString(inlineStrCell("E"+rs, 2, it.SKU))
		s4.WriteString(inlineStrCell("F"+rs, 2, it.Name))
		s4.WriteString(numCell("G"+rs, 6, it.SumSalesLast12M))
		s4.WriteString(numCell("H"+rs, 6, it.ClosingStock))
		s4.WriteString(numCell("I"+rs, 4, it.DaysOfSupply))
		s4.WriteString(numCell("J"+rs, 4, it.OverstockValue))
		s4.WriteString(`</row>`)
	}
	s4.WriteString(`</sheetData></worksheet>`)
	if err := addFile("xl/worksheets/sheet4.xml", s4.String()); err != nil {
		return nil, err
	}

	if err := zw.Close(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

// CleanFilenamePart очищает наименование склада или поставщика для безопасного использования
// в имени файла Windows/macOS/Linux, заменяя прямые кавычки "..." на «...».
func CleanFilenamePart(raw string) string {
	var qBuf strings.Builder
	openQuote := true
	runes := []rune(strings.TrimSpace(raw))
	for idx, ch := range runes {
		if ch == '"' {
			if openQuote {
				if idx > 0 && runes[idx-1] != ' ' {
					qBuf.WriteRune(' ')
				}
				qBuf.WriteRune('«')
			} else {
				qBuf.WriteRune('»')
			}
			openQuote = !openQuote
			continue
		}
		qBuf.WriteRune(ch)
	}
	replacer := strings.NewReplacer(`/`, "_", `\`, "_", `:`, "-", `*`, "", `?`, "", `<`, "", `>`, "", `|`, "")
	cleaned := strings.Join(strings.Fields(replacer.Replace(qBuf.String())), " ")
	if len([]rune(cleaned)) > 120 {
		cleaned = string([]rune(cleaned)[:120])
	}
	return cleaned
}

// supplierOrderWarehouseNames — отображаемые названия складов в выгрузке
// «Заказ поставщику»: внутренние названия складов из ведомости заменяются
// на названия организаций — и в столбце «Наименование склада», и в имени файла.
var supplierOrderWarehouseNames = map[string]string{
	"Склад Кореличи": "Мирсититорг",
	"Склад Мир":      "Мирстроймаркет",
}

// normalizeWarehouseKey приводит название склада к виду для сравнения:
// любые пробельные символы (включая неразрывный) схлопываются в один
// обычный пробел, регистр не важен (батч-74: в ведомости склад может быть
// записан как «Склад  Мир» или с неразрывным пробелом — переименование
// в организацию обязано срабатывать и тогда).
func normalizeWarehouseKey(warehouse string) string {
	return strings.ToLower(strings.Join(strings.Fields(warehouse), " "))
}

func displayWarehouseName(warehouse string) string {
	key := normalizeWarehouseKey(warehouse)
	for name, display := range supplierOrderWarehouseNames {
		if normalizeWarehouseKey(name) == key {
			return display
		}
	}
	switch key {
	case "мир":
		return "Мирстроймаркет"
	case "кореличи":
		return "Мирсититорг"
	}
	return warehouse
}

// DisplayWarehouseName — отображаемое название склада (организация) для
// писем и подписей: «Склад Мир» -> «Мирстроймаркет» (батч-74).
func DisplayWarehouseName(warehouse string) string {
	return displayWarehouseName(warehouse)
}

// FormatSupplierOrderFilename формирует имя файла заказа поставщику строго по шаблону:
// "<Наименование склада>, <Наименование поставщика>, <текущая дата заказа>.xlsx".
func FormatSupplierOrderFilename(warehouse string, supplier string, orderDate time.Time) string {
	wh := CleanFilenamePart(displayWarehouseName(warehouse))
	if wh == "" {
		wh = "Все склады"
	}
	sup := CleanFilenamePart(supplier)
	if sup == "" {
		sup = "Поставщик не указан"
	}
	dateStr := orderDate.Format("02.01.2006")
	return fmt.Sprintf("%s, %s, %s.xlsx", wh, sup, dateStr)
}

// GenerateSingleSupplierOrderXLSX формирует одностраничную Excel-таблицу заказа поставщику
// без цветовой заливки ячеек из 7 столбцов:
//  1. Наименование склада
//  2. Артикул
//  3. Номенклатура
//  4. Ед. ("шт.")
//  5. Продажи (последние 12 месяцев)
//  6. Остаток
//  7. Заказ
func GenerateSingleSupplierOrderXLSX(report *model.CalculationReport, filterWarehouse string, filterSupplier string) ([]byte, error) {
	return GenerateSingleSupplierOrderXLSXEx(report, filterWarehouse, filterSupplier, true)
}

// GenerateSingleSupplierOrderXLSXEx: extended=true — текущий формат из 7 столбцов
// (со столбцами 5 «Продажи» и 6 «Остаток»); extended=false — короткий формат
// из 5 столбцов без «Продажи» и «Остаток» (батч-59, столбец «Расширенный заказ»).
func GenerateSingleSupplierOrderXLSXEx(report *model.CalculationReport, filterWarehouse string, filterSupplier string, extended bool) ([]byte, error) {
	return generateSingleSupplierOrderXLSX(report, filterWarehouse, filterSupplier, extended, false)
}

// GenerateSingleSupplierOrderXLSXCopy (батч-84): копия заказа для внутреннего
// получателя — всегда расширенный формат из 7 столбцов («Продажи», «Остаток»)
// и итоговая строка «Итого» внизу с суммарным количеством заказа.
func GenerateSingleSupplierOrderXLSXCopy(report *model.CalculationReport, filterWarehouse string, filterSupplier string) ([]byte, error) {
	return generateSingleSupplierOrderXLSX(report, filterWarehouse, filterSupplier, true, true)
}

func generateSingleSupplierOrderXLSX(report *model.CalculationReport, filterWarehouse string, filterSupplier string, extended bool, withTotals bool) ([]byte, error) {
	var orderItems []model.CalculatedItem
	for _, it := range report.Items {
		if it.FinalOrderQty <= 0 {
			continue
		}
		if filterWarehouse != "" && it.Warehouse != filterWarehouse {
			continue
		}
		supName := strings.TrimSpace(it.Supplier)
		if filterSupplier != "" && supName != filterSupplier && !(filterSupplier == "(Поставщик не указан)" && supName == "") {
			continue
		}
		orderItems = append(orderItems, it)
	}

	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)

	addFile := func(name, content string) error {
		return addZipPart(zw, name, []byte(content))
	}

	if err := addFile("[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`); err != nil {
		return nil, err
	}

	if err := addFile("_rels/.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`); err != nil {
		return nil, err
	}

	if err := addFile("xl/_rels/workbook.xml.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`); err != nil {
		return nil, err
	}

	if err := addFile("xl/workbook.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="Заказ поставщику" sheetId="1" r:id="rId1"/>
  </sheets>
</workbook>`); err != nil {
		return nil, err
	}

	if err := addFile("xl/styles.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <numFmts count="2">
    <numFmt numFmtId="165" formatCode="#,##0"/>
    <numFmt numFmtId="166" formatCode="#,##0.00"/>
  </numFmts>
  <fonts count="2">
    <font><sz val="11"/><color rgb="FF000000"/><name val="Calibri"/></font>
    <font><b/><sz val="11"/><color rgb="FF000000"/><name val="Calibri"/></font>
  </fonts>
  <fills count="2">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
  </fills>
  <borders count="2">
    <border><left/><right/><top/><bottom/><diagonal/></border>
    <border>
      <left style="thin"><color rgb="FFCBD5E1"/></left>
      <right style="thin"><color rgb="FFCBD5E1"/></right>
      <top style="thin"><color rgb="FFCBD5E1"/></top>
      <bottom style="thin"><color rgb="FFCBD5E1"/></bottom>
      <diagonal/>
    </border>
  </borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="6">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment vertical="center"/></xf>
    <xf numFmtId="165" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
    <xf numFmtId="166" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
  </cellXfs>
  <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`); err != nil {
		return nil, err
	}

	lastColLetter := "G"
	if !extended {
		lastColLetter = "E"
	}
	if withTotals {
		lastColLetter = "H"
	}
	dimensionRef := "A1:" + lastColLetter + "1"
	if len(orderItems) > 0 {
		lastRow := len(orderItems) + 1
		if withTotals {
			lastRow++
		}
		dimensionRef = fmt.Sprintf("A1:%s%d", lastColLetter, lastRow)
	}
	colSum := ""
	if withTotals {
		colSum = "  <col min=\"8\" max=\"8\" width=\"14\" customWidth=\"1\"/>\n"
	}
	var s1 strings.Builder
	s1.WriteString(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<dimension ref="` + dimensionRef + `"/>
<sheetViews><sheetView workbookViewId="0"/></sheetViews>
<sheetFormatPr defaultRowHeight="15"/>
<cols>
  <col min="1" max="1" width="22" customWidth="1"/>
  <col min="2" max="2" width="16" customWidth="1"/>
  <col min="3" max="3" width="54" customWidth="1"/>
  <col min="4" max="4" width="8" customWidth="1"/>
  <col min="5" max="7" width="12" customWidth="1"/>
` + colSum + `</cols><sheetData>`)

	headers := []string{"Наименование склада", "Артикул", "Номенклатура", "Ед.", "Продажи", "Остаток", "Заказ"}
	if !extended {
		headers = []string{"Наименование склада", "Артикул", "Номенклатура", "Ед.", "Заказ"}
	}
	if withTotals {
		headers = append(headers, "Сумма")
	}
	s1.WriteString(`<row r="1" ht="26" customHeight="1">`)
	for i, h := range headers {
		s1.WriteString(inlineStrCell(ColIndexToLetters(i+1)+"1", 1, h))
	}
	s1.WriteString(`</row>`)

	for idx, it := range orderItems {
		rs := strconv.Itoa(idx + 2)
		s1.WriteString(`<row r="` + rs + `" ht="20" customHeight="1">`)
		s1.WriteString(inlineStrCell("A"+rs, 2, displayWarehouseName(it.Warehouse)))
		s1.WriteString(inlineStrCell("B"+rs, 2, it.SKU))
		s1.WriteString(inlineStrCell("C"+rs, 2, it.Name))
		s1.WriteString(inlineStrCell("D"+rs, 4, "шт."))
		if extended {
			s1.WriteString(numCell("E"+rs, 3, it.SumSalesLast12M))
			s1.WriteString(numCell("F"+rs, 3, it.ClosingStock))
			s1.WriteString(numCell("G"+rs, 3, float64(it.FinalOrderQty)))
			if withTotals {
				s1.WriteString(numCell("H"+rs, 5, math.Round(float64(it.FinalOrderQty)*it.PurchasePrice*100)/100))
			}
		} else {
			s1.WriteString(numCell("E"+rs, 3, float64(it.FinalOrderQty)))
		}
		s1.WriteString(`</row>`)
	}
	if withTotals && len(orderItems) > 0 {
		totalRow := strconv.Itoa(len(orderItems) + 2)
		var totalQty, totalSum float64
		for _, it := range orderItems {
			totalQty += float64(it.FinalOrderQty)
			totalSum += math.Round(float64(it.FinalOrderQty)*it.PurchasePrice*100) / 100
		}
		s1.WriteString(`<row r="` + totalRow + `" ht="20" customHeight="1">`)
		s1.WriteString(inlineStrCell("A"+totalRow, 1, "Итого"))
		s1.WriteString(numCell("G"+totalRow, 3, totalQty))
		s1.WriteString(numCell("H"+totalRow, 5, totalSum))
		s1.WriteString(`</row>`)
	}
	s1.WriteString(`</sheetData>`)
	if len(orderItems) > 0 {
		s1.WriteString(fmt.Sprintf(`<autoFilter ref="A1:%s%d"/>`, lastColLetter, len(orderItems)+1))
	}
	s1.WriteString(`</worksheet>`)
	if err := addFile("xl/worksheets/sheet1.xml", s1.String()); err != nil {
		return nil, err
	}

	if err := zw.Close(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

func inlineStrCell(ref string, style int, text string) string {
	return fmt.Sprintf(`<c r="%s" s="%d" t="inlineStr"><is><t xml:space="preserve">%s</t></is></c>`,
		ref, style, html.EscapeString(sanitizeXMLText(text)))
}

func numCell(ref string, style int, val float64) string {
	if math.IsNaN(val) || math.IsInf(val, 0) {
		val = 0
	}
	formatted := strconv.FormatFloat(val, 'f', -1, 64)
	return fmt.Sprintf(`<c r="%s" s="%d"><v>%s</v></c>`, ref, style, formatted)
}

func emptyStyledCell(ref string, style int) string {
	return fmt.Sprintf(`<c r="%s" s="%d"/>`, ref, style)
}

// GenerateStaryoExportXLSX формирует однолистовый Excel-файл «Старьё» без заливки
// со строго 5 столбцами: «Склад», «Артикул», «Номенклатура», «Цена», «Розница»
// только по позициям, отмеченным галочкой в столбце «+».
func GenerateStaryoExportXLSX(markedItems []model.CalculatedItem) ([]byte, error) {
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)

	addFile := func(name, content string) error {
		return addZipPart(zw, name, []byte(content))
	}

	if err := addFile("[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`); err != nil {
		return nil, err
	}

	if err := addFile("_rels/.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`); err != nil {
		return nil, err
	}

	if err := addFile("xl/_rels/workbook.xml.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`); err != nil {
		return nil, err
	}

	if err := addFile("xl/workbook.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="Старьё" sheetId="1" r:id="rId1"/>
  </sheets>
</workbook>`); err != nil {
		return nil, err
	}

	if err := addFile("xl/styles.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <numFmts count="1">
    <numFmt numFmtId="164" formatCode="#,##0.00"/>
  </numFmts>
  <fonts count="2">
    <font><sz val="11"/><color rgb="FF000000"/><name val="Calibri"/></font>
    <font><b/><sz val="11"/><color rgb="FF000000"/><name val="Calibri"/></font>
  </fonts>
  <fills count="2">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
  </fills>
  <borders count="2">
    <border><left/><right/><top/><bottom/><diagonal/></border>
    <border>
      <left style="thin"><color rgb="FFCBD5E1"/></left>
      <right style="thin"><color rgb="FFCBD5E1"/></right>
      <top style="thin"><color rgb="FFCBD5E1"/></top>
      <bottom style="thin"><color rgb="FFCBD5E1"/></bottom>
      <diagonal/>
    </border>
  </borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="5">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment vertical="center"/></xf>
    <xf numFmtId="164" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
  </cellXfs>
  <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`); err != nil {
		return nil, err
	}

	var s1 strings.Builder
	s1.WriteString(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<cols>
  <col min="1" max="1" width="22" customWidth="1"/>
  <col min="2" max="2" width="18" customWidth="1"/>
  <col min="3" max="3" width="56" customWidth="1"/>
  <col min="4" max="4" width="14" customWidth="1"/>
  <col min="5" max="5" width="14" customWidth="1"/>
</cols><sheetData>`)

	s1.WriteString(`<row r="1" ht="24" customHeight="1">`)
	for i, h := range []string{"Склад", "Артикул", "Номенклатура", "Цена", "Розница"} {
		s1.WriteString(inlineStrCell(ColIndexToLetters(i+1)+"1", 1, h))
	}
	s1.WriteString(`</row>`)

	for idx, it := range markedItems {
		rs := strconv.Itoa(idx + 2)
		s1.WriteString(`<row r="` + rs + `" ht="20" customHeight="1">`)
		s1.WriteString(inlineStrCell("A"+rs, 2, it.Warehouse))
		s1.WriteString(inlineStrCell("B"+rs, 2, it.SKU))
		s1.WriteString(inlineStrCell("C"+rs, 2, it.Name))
		s1.WriteString(numCell("D"+rs, 3, math.Round(it.PurchasePrice*100)/100))
		if it.RetailPrice > 0 || strings.TrimSpace(it.RetailRaw) != "" {
			s1.WriteString(numCell("E"+rs, 3, math.Round(it.RetailPrice*100)/100))
		} else {
			s1.WriteString(emptyStyledCell("E"+rs, 3))
		}
		s1.WriteString(`</row>`)
	}
	s1.WriteString(`</sheetData>`)
	if len(markedItems) > 0 {
		s1.WriteString(fmt.Sprintf(`<autoFilter ref="A1:E%d"/>`, len(markedItems)+1))
	}
	s1.WriteString(`</worksheet>`)
	if err := addFile("xl/worksheets/sheet1.xml", s1.String()); err != nil {
		return nil, err
	}

	if err := zw.Close(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

// sanitizeSheetName приводит имя листа к допустимому для Excel виду:
// без символов []:*?/\ и не длиннее 31 символа.
func sanitizeSheetName(name string) string {
	name = strings.NewReplacer("[", " ", "]", " ", ":", " ", "*", " ", "?", " ", "/", " ", "\\", " ").Replace(name)
	name = strings.TrimSpace(name)
	if name == "" {
		name = "Таблица"
	}
	if r := []rune(name); len(r) > 31 {
		name = string(r[:31])
	}
	return name
}

// GenerateScanTableXLSX (батч-91) формирует однолистовый Excel-файл из
// произвольной таблицы строк: заголовки + строки. Столбцы из numericCols
// записываются числами (если текст разбирается как число), остальные — текстом.
// Используется кнопками «Сохранить в Excel» в окнах «Задвоенный товар» и
// «Неактуальный товар».
func GenerateScanTableXLSX(sheetName string, headers []string, rows [][]string, numericCols map[int]bool) ([]byte, error) {
	if len(headers) == 0 {
		return nil, fmt.Errorf("нет столбцов для выгрузки")
	}
	isDuplicatePairSheet := strings.EqualFold(strings.TrimSpace(sheetName), "Задвоенный товар")
	sheetName = sanitizeSheetName(sheetName)

	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)

	addFile := func(name, content string) error {
		return addZipPart(zw, name, []byte(content))
	}

	if err := addFile("[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`); err != nil {
		return nil, err
	}

	if err := addFile("_rels/.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`); err != nil {
		return nil, err
	}

	if err := addFile("xl/_rels/workbook.xml.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`); err != nil {
		return nil, err
	}

	if err := addFile("xl/workbook.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="`+html.EscapeString(sheetName)+`" sheetId="1" r:id="rId1"/>
  </sheets>
</workbook>`); err != nil {
		return nil, err
	}

	if err := addFile("xl/styles.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <numFmts count="1">
    <numFmt numFmtId="164" formatCode="#,##0.00"/>
  </numFmts>
  <fonts count="2">
    <font><sz val="11"/><color rgb="FF000000"/><name val="Calibri"/></font>
    <font><b/><sz val="11"/><color rgb="FF000000"/><name val="Calibri"/></font>
  </fonts>
  <fills count="4">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFF2F7FC"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFFFF8E8"/><bgColor indexed="64"/></patternFill></fill>
  </fills>
  <borders count="2">
    <border><left/><right/><top/><bottom/><diagonal/></border>
    <border>
      <left style="thin"><color rgb="FFCBD5E1"/></left>
      <right style="thin"><color rgb="FFCBD5E1"/></right>
      <top style="thin"><color rgb="FFCBD5E1"/></top>
      <bottom style="thin"><color rgb="FFCBD5E1"/></bottom>
      <diagonal/>
    </border>
  </borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="9">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment vertical="center"/></xf>
    <xf numFmtId="164" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
    <xf numFmtId="0" fontId="0" fillId="2" borderId="1" xfId="0" applyFill="1" applyFont="1" applyBorder="1" applyAlignment="1"><alignment vertical="center"/></xf>
    <xf numFmtId="0" fontId="0" fillId="3" borderId="1" xfId="0" applyFill="1" applyFont="1" applyBorder="1" applyAlignment="1"><alignment vertical="center"/></xf>
    <xf numFmtId="164" fontId="0" fillId="2" borderId="1" xfId="0" applyNumberFormat="1" applyFill="1" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
    <xf numFmtId="164" fontId="0" fillId="3" borderId="1" xfId="0" applyNumberFormat="1" applyFill="1" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
  </cellXfs>
  <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`); err != nil {
		return nil, err
	}

	// Ширина столбцов — по самой длинной ячейке (заголовок и значения).
	colCount := len(headers)
	var s1 strings.Builder
	s1.WriteString(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<cols>`)
	for c := 0; c < colCount; c++ {
		maxLen := len([]rune(headers[c]))
		for _, row := range rows {
			if c < len(row) {
				if n := len([]rune(row[c])); n > maxLen {
					maxLen = n
				}
			}
		}
		width := float64(maxLen) + 2
		if width < 10 {
			width = 10
		}
		if width > 60 {
			width = 60
		}
		s1.WriteString(fmt.Sprintf(`  <col min="%d" max="%d" width="%s" customWidth="1"/>`+"\n", c+1, c+1, strconv.FormatFloat(width, 'f', 1, 64)))
	}
	s1.WriteString(`</cols><sheetData>`)

	s1.WriteString(`<row r="1" ht="24" customHeight="1">`)
	for i, h := range headers {
		s1.WriteString(inlineStrCell(ColIndexToLetters(i+1)+"1", 1, h))
	}
	s1.WriteString(`</row>`)

	for idx, row := range rows {
		rs := strconv.Itoa(idx + 2)
		textStyle, numberStyle := 2, 3
		if isDuplicatePairSheet {
			// Экспорт пар идёт двумя соседними строками; каждая пара получает
			// один общий мягкий цвет, следующая пара — второй цвет «зебры».
			if (idx/2)%2 == 0 {
				textStyle, numberStyle = 5, 7
			} else {
				textStyle, numberStyle = 6, 8
			}
		}
		s1.WriteString(`<row r="` + rs + `" ht="20" customHeight="1">`)
		for c := 0; c < colCount; c++ {
			val := ""
			if c < len(row) {
				val = row[c]
			}
			ref := ColIndexToLetters(c+1) + rs
			if numericCols[c] {
				if f, err := strconv.ParseFloat(strings.ReplaceAll(strings.TrimSpace(val), ",", "."), 64); err == nil {
					s1.WriteString(numCell(ref, numberStyle, f))
					continue
				}
			}
			s1.WriteString(inlineStrCell(ref, textStyle, val))
		}
		s1.WriteString(`</row>`)
	}
	s1.WriteString(`</sheetData>`)
	if len(rows) > 0 {
		s1.WriteString(fmt.Sprintf(`<autoFilter ref="A1:%s%d"/>`, ColIndexToLetters(colCount), len(rows)+1))
	}
	s1.WriteString(`</worksheet>`)
	if err := addFile("xl/worksheets/sheet1.xml", s1.String()); err != nil {
		return nil, err
	}

	if err := zw.Close(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}
