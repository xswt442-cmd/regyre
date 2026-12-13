package httpapi

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/xswt442-cmd/regyre/internal/app"
	"github.com/xswt442-cmd/regyre/internal/store/sqlite"
)

func TestLocalHostOnly(t *testing.T) {
	handler := localHostOnly(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	}))
	for _, tc := range []struct {
		host string
		want int
	}{
		{"127.0.0.1:8080", http.StatusNoContent},
		{"localhost:8080", http.StatusNoContent},
		{"[::1]:8080", http.StatusNoContent},
		{"example.test:8080", http.StatusForbidden},
	} {
		t.Run(tc.host, func(t *testing.T) {
			request := httptest.NewRequest(http.MethodGet, "http://"+tc.host+"/", nil)
			response := httptest.NewRecorder()
			handler.ServeHTTP(response, request)
			if response.Code != tc.want {
				t.Errorf("status = %d, want %d", response.Code, tc.want)
			}
		})
	}
}

func TestSameOrigin(t *testing.T) {
	handler := sameOrigin(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	}))
	for _, tc := range []struct {
		origin string
		want   int
	}{
		{"", http.StatusNoContent},
		{"http://127.0.0.1:5173", http.StatusNoContent},
		{"http://127.0.0.1:8080", http.StatusForbidden},
		{"https://example.test", http.StatusForbidden},
		{"null", http.StatusForbidden},
	} {
		t.Run(tc.origin, func(t *testing.T) {
			request := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:5173/api/books", nil)
			if tc.origin != "" {
				request.Header.Set("Origin", tc.origin)
			}
			response := httptest.NewRecorder()
			handler.ServeHTTP(response, request)
			if response.Code != tc.want {
				t.Errorf("status = %d, want %d", response.Code, tc.want)
			}
		})
	}
}

func TestDecodePayloadTooLargeReturns413AndOptionalArchiveFields(t *testing.T) {
	db, err := sqlite.Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := sqlite.Migrate(t.Context(), db); err != nil {
		t.Fatal(err)
	}
	service := app.New(sqlite.NewStore(db))
	handler := Handler(service, nil, nil, nil, nil)

	// >1 MiB body on create book returns 413.
	oversized := `{"title":"` + strings.Repeat("a", (1<<20)+64) + `"}`
	req := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:8080/api/books", strings.NewReader(oversized))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("oversized status = %d, want 413 (body=%s)", rec.Code, rec.Body.String())
	}

	// POST /api/books/import allows omitted description and hypothesis like MCP.
	bookID := uuid.NewString()
	branchID := uuid.NewString()
	archiveBody := bytes.NewBufferString(`{"formatVersion":"regyre.book.v1","book":{"id":"` + bookID + `","title":"Imported","baselineBranchId":"` + branchID + `"},"branches":[{"id":"` + branchID + `","bookId":"` + bookID + `","name":"Baseline","headEventId":null,"baseline":true,"parentBranchId":null,"forkEventId":null}],"events":[],"causalEdges":[]}`)
	importReq := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:8080/api/books/import", archiveBody)
	importReq.Header.Set("Content-Type", "application/json")
	importRec := httptest.NewRecorder()
	handler.ServeHTTP(importRec, importReq)
	if importRec.Code != http.StatusCreated {
		t.Fatalf("import omitted optionals status = %d, want 201 (body=%s)", importRec.Code, importRec.Body.String())
	}
}
