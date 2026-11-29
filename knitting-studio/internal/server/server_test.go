package server

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestHealthAndStaticIndex(t *testing.T) {
	app := New(false, t.TempDir())
	h := app.Handler()

	req := httptest.NewRequest(http.MethodGet, "/api/health", nil)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 for /api/health, got %d", rec.Code)
	}
	var payload map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
		t.Fatalf("invalid health json: %v", err)
	}
	if payload["status"] != "ok" {
		t.Fatalf("unexpected health status: %v", payload["status"])
	}

	reqIdx := httptest.NewRequest(http.MethodGet, "/", nil)
	recIdx := httptest.NewRecorder()
	h.ServeHTTP(recIdx, reqIdx)
	if recIdx.Code != http.StatusOK {
		t.Fatalf("expected 200 for /, got %d", recIdx.Code)
	}
	if !bytes.Contains(recIdx.Body.Bytes(), []byte("Вязальный Конструктор")) {
		t.Fatalf("index.html missing expected title")
	}
}

func TestProjectsCRUD(t *testing.T) {
	app := New(false, t.TempDir())
	h := app.Handler()

	body := []byte(`{
		"id": "snowflake_01",
		"title": "Снежинка",
		"width": 24,
		"height": 28,
		"colorCount": 2,
		"data": {"grid": [0,1,0]}
	}`)
	reqSave := httptest.NewRequest(http.MethodPost, "/api/projects", bytes.NewReader(body))
	recSave := httptest.NewRecorder()
	h.ServeHTTP(recSave, reqSave)
	if recSave.Code != http.StatusOK {
		t.Fatalf("save failed: %d %s", recSave.Code, recSave.Body.String())
	}

	reqList := httptest.NewRequest(http.MethodGet, "/api/projects", nil)
	recList := httptest.NewRecorder()
	h.ServeHTTP(recList, reqList)
	if recList.Code != http.StatusOK {
		t.Fatalf("list failed: %d", recList.Code)
	}
	if !bytes.Contains(recList.Body.Bytes(), []byte("snowflake_01")) {
		t.Fatalf("saved project not in list: %s", recList.Body.String())
	}

	reqGet := httptest.NewRequest(http.MethodGet, "/api/projects/snowflake_01", nil)
	recGet := httptest.NewRecorder()
	h.ServeHTTP(recGet, reqGet)
	if recGet.Code != http.StatusOK {
		t.Fatalf("get failed: %d", recGet.Code)
	}

	reqBad := httptest.NewRequest(http.MethodGet, "/api/projects/..%2Fsecret", nil)
	recBad := httptest.NewRecorder()
	h.ServeHTTP(recBad, reqBad)
	if recBad.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for invalid id, got %d", recBad.Code)
	}

	reqDel := httptest.NewRequest(http.MethodDelete, "/api/projects/snowflake_01", nil)
	recDel := httptest.NewRecorder()
	h.ServeHTTP(recDel, reqDel)
	if recDel.Code != http.StatusOK {
		t.Fatalf("delete failed: %d", recDel.Code)
	}
}
