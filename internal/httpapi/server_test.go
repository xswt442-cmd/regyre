package httpapi

import (
	"net/http"
	"net/http/httptest"
	"testing"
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
