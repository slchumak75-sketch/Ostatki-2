package server

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/slchumak75-sketch/Ostatki-2/internal/xlsx"
)

// handleExportScanTable (батч-91): кнопки «Сохранить в Excel» в окнах
// «Задвоенный товар» и «Неактуальный товар». Клиент присылает готовую таблицу
// (заголовки и строки в том виде, как они показаны в окне), сервер собирает
// настоящий .xlsx: numericCols — номера столбцов, которые записываются
// числами, а не текстом.
func (s *AppServer) handleExportScanTable(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, 405, "требуется POST")
		return
	}
	var req struct {
		FileName    string     `json:"fileName"`
		SheetName   string     `json:"sheetName"`
		Headers     []string   `json:"headers"`
		Rows        [][]string `json:"rows"`
		NumericCols []int      `json:"numericCols"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<20)).Decode(&req); err != nil {
		writeError(w, 400, "некорректный запрос на сохранение таблицы")
		return
	}
	if len(req.Headers) == 0 || len(req.Headers) > 32 {
		writeError(w, 400, "в таблице нет столбцов для сохранения")
		return
	}
	if len(req.Rows) == 0 {
		writeError(w, 400, "в таблице нет строк для сохранения")
		return
	}
	if len(req.Rows) > 20000 {
		writeError(w, 400, "слишком много строк для одного файла")
		return
	}
	numeric := make(map[int]bool, len(req.NumericCols))
	for _, c := range req.NumericCols {
		numeric[c] = true
	}
	outBytes, err := xlsx.GenerateScanTableXLSX(req.SheetName, req.Headers, req.Rows, numeric)
	if err != nil {
		writeError(w, 500, "ошибка формирования файла Excel: "+err.Error())
		return
	}
	dlName := strings.TrimSpace(req.FileName)
	if dlName == "" || !strings.HasSuffix(strings.ToLower(dlName), ".xlsx") {
		dlName = fmt.Sprintf("Таблица, %s.xlsx", time.Now().Format("02.01.2006"))
	}
	sendXLSXAttachment(w, dlName, outBytes)
}
