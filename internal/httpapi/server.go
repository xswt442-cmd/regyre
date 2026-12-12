package httpapi

import (
	"context"
	"database/sql"
	"encoding/json"
	"log"
	"net"
	"net/http"
	"path/filepath"
	"strings"
	"time"

	"github.com/xswt442-cmd/regyre/internal/app"
)

func Handler(service *app.Service, db *sql.DB, webDir string, mcpHandler http.Handler, gateway *Gateway) http.Handler {
	mux := http.NewServeMux()
	api := booksAPI(service)
	ready := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
		defer cancel()
		if err := db.PingContext(ctx); err != nil {
			writeJSON(w, http.StatusServiceUnavailable, map[string]bool{"ready": false})
			return
		}
		writeJSON(w, http.StatusOK, map[string]bool{"ready": true})
	})
	if gateway != nil {
		mux.Handle("/api/session", gateway.protect("owner", gateway.sessionHandler()))
		mux.Handle("/api/", gateway.protect("owner", gateway.requireOwnerSession(api)))
		mux.Handle("/mcp", gateway.protect("agent", mcpHandler))
		mux.Handle("GET /readyz", gateway.protect("owner", ready))
		return mux
	}
	mux.Handle("/api/", sameOrigin(api))
	mux.Handle("/mcp", sameOrigin(mcpHandler))
	mux.Handle("GET /readyz", ready)
	mux.Handle("GET /assets/", http.FileServer(http.Dir(webDir)))
	index := func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-cache")
		http.ServeFile(w, r, filepath.Join(webDir, "index.html"))
	}
	mux.HandleFunc("GET /{$}", index)
	mux.HandleFunc("GET /books/{book}", index)
	mux.HandleFunc("GET /books/{book}/graph", index)
	mux.HandleFunc("GET /books/{book}/compare", index)
	return localHostOnly(mux)
}

func sameOrigin(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		origins := r.Header.Values("Origin")
		if len(origins) > 1 || (len(origins) == 1 && origins[0] != "http://"+r.Host) {
			writeJSON(w, http.StatusForbidden, errorBody{Code: "forbidden", Error: "origin is not allowed"})
			return
		}
		next.ServeHTTP(w, r)
	})
}

func writeJSON(w http.ResponseWriter, status int, data any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(data); err != nil {
		log.Printf("write JSON: %v", err)
	}
}

func localHostOnly(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		host, _, err := net.SplitHostPort(r.Host)
		if err != nil {
			host = strings.Trim(r.Host, "[]")
		}
		if !strings.EqualFold(host, "localhost") && !net.ParseIP(host).IsLoopback() {
			http.Error(w, "invalid Host", http.StatusForbidden)
			return
		}
		w.Header().Set("X-Content-Type-Options", "nosniff")
		next.ServeHTTP(w, r)
	})
}
