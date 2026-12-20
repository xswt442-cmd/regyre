package httpapi

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/xswt442-cmd/regyre/internal/app"
	"github.com/xswt442-cmd/regyre/internal/store/sqlite"
)

func TestLoginRateLimitIPv6Prefix64AndGlobalBackoff(t *testing.T) {
	now := time.Date(2026, 12, 20, 12, 0, 0, 0, time.UTC)
	gateway := testGateway()
	gateway.now = func() time.Time { return now }
	handler := Handler(nil, nil, nil, http.NotFoundHandler(), gateway)

	// 5 failures from distinct hosts inside the same IPv6 /64 prefix must block the entire /64.
	for i := 1; i <= maxLoginFailures; i++ {
		req := httptest.NewRequest(http.MethodPost, "/api/session", strings.NewReader(`{"email":"owner@example.test","password":"wrong"}`))
		req.Host = gateway.OriginHost
		req.Header.Set("Origin", gateway.PublicOrigin)
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set(gatewaySecretHeader, gateway.Secret)
		req.Header.Set(gatewayClientHeader, "owner")
		req.Header.Set(gatewayClientIPHeader, "2001:db8:1:2::"+string(rune('0'+i)))
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("attempt %d status = %d, want 401", i, rec.Code)
		}
	}

	// Another address in the same /64 must now receive 429.
	blockedReq := httptest.NewRequest(http.MethodPost, "/api/session", strings.NewReader(`{"email":"owner@example.test","password":"wrong"}`))
	blockedReq.Host = gateway.OriginHost
	blockedReq.Header.Set("Origin", gateway.PublicOrigin)
	blockedReq.Header.Set("Content-Type", "application/json")
	blockedReq.Header.Set(gatewaySecretHeader, gateway.Secret)
	blockedReq.Header.Set(gatewayClientHeader, "owner")
	blockedReq.Header.Set(gatewayClientIPHeader, "2001:db8:1:2::99")
	blockedRec := httptest.NewRecorder()
	handler.ServeHTTP(blockedRec, blockedReq)
	if blockedRec.Code != http.StatusTooManyRequests || blockedRec.Header().Get("Retry-After") == "" {
		t.Fatalf("same /64 status = %d retry-after = %q, want 429", blockedRec.Code, blockedRec.Header().Get("Retry-After"))
	}

	// Different /64 should still be allowed until global threshold is reached.
	remainingGlobal := maxGlobalLoginFailures - maxLoginFailures
	for i := range remainingGlobal {
		req := httptest.NewRequest(http.MethodPost, "/api/session", strings.NewReader(`{"email":"owner@example.test","password":"wrong"}`))
		req.Host = gateway.OriginHost
		req.Header.Set("Origin", gateway.PublicOrigin)
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set(gatewaySecretHeader, gateway.Secret)
		req.Header.Set(gatewayClientHeader, "owner")
		req.Header.Set(gatewayClientIPHeader, "198.51.100."+string(rune('1'+i)))
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("global attempt %d status = %d, want 401", i, rec.Code)
		}
	}

	// Brand-new IP must now hit global backoff (429, Retry-After >= 60).
	globalBlocked := httptest.NewRequest(http.MethodPost, "/api/session", strings.NewReader(`{"email":"owner@example.test","password":"wrong"}`))
	globalBlocked.Host = gateway.OriginHost
	globalBlocked.Header.Set("Origin", gateway.PublicOrigin)
	globalBlocked.Header.Set("Content-Type", "application/json")
	globalBlocked.Header.Set(gatewaySecretHeader, gateway.Secret)
	globalBlocked.Header.Set(gatewayClientHeader, "owner")
	globalBlocked.Header.Set(gatewayClientIPHeader, "203.0.113.200")
	globalRec := httptest.NewRecorder()
	handler.ServeHTTP(globalRec, globalBlocked)
	if globalRec.Code != http.StatusTooManyRequests {
		t.Fatalf("global backoff status = %d, want 429", globalRec.Code)
	}

	// After backoff expires, valid login succeeds and resets global backoff state.
	now = now.Add(loginBlockDuration + time.Second)
	okReq := httptest.NewRequest(http.MethodPost, "/api/session", strings.NewReader(`{"email":"`+gateway.OwnerEmail+`","password":"`+gateway.OwnerPassword+`"}`))
	okReq.Host = gateway.OriginHost
	okReq.Header.Set("Origin", gateway.PublicOrigin)
	okReq.Header.Set("Content-Type", "application/json")
	okReq.Header.Set(gatewaySecretHeader, gateway.Secret)
	okReq.Header.Set(gatewayClientHeader, "owner")
	okReq.Header.Set(gatewayClientIPHeader, "203.0.113.200")
	okRec := httptest.NewRecorder()
	handler.ServeHTTP(okRec, okReq)
	if okRec.Code != http.StatusNoContent {
		t.Fatalf("valid login after backoff status = %d, want 204", okRec.Code)
	}
}

func TestExportDeniedInPublicReadDomainAndHTTP(t *testing.T) {
	ctx := t.Context()
	db, err := sqlite.Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := sqlite.Migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	service := app.New(sqlite.NewStore(db))
	book, err := service.CreateBook(ctx, "Export Test", "desc")
	if err != nil {
		t.Fatal(err)
	}

	if _, err := service.ExportBook(app.PublicRead(context.Background()), book.ID); !errors.Is(err, app.ErrUnauthorized) {
		t.Fatalf("ExportBook(PublicRead) = %v, want ErrUnauthorized", err)
	}

	gateway := testGateway()
	handler := Handler(service, nil, nil, http.NotFoundHandler(), gateway)
	rec := hostedRequest(handler, http.MethodGet, "/api/books/"+book.ID+"/export?format=json", "")
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("anonymous /export status = %d, want 401", rec.Code)
	}
}

func TestLocalSecurityHeadersAndAssetsDirectoryBlocked(t *testing.T) {
	webFS := fstest.MapFS{
		"index.html":    {Data: []byte("<!doctype html><html><body>ok</body></html>")},
		"assets/app.js": {Data: []byte("console.log('ok');")},
	}
	handler := Handler(nil, nil, webFS, http.NotFoundHandler(), nil)

	indexReq := httptest.NewRequest(http.MethodGet, "/", nil)
	indexReq.Host = "127.0.0.1:8080"
	indexRec := httptest.NewRecorder()
	handler.ServeHTTP(indexRec, indexReq)
	if indexRec.Code != http.StatusOK {
		t.Fatalf("GET / status = %d, want 200", indexRec.Code)
	}
	if got := indexRec.Header().Get("X-Frame-Options"); got != "DENY" {
		t.Fatalf("X-Frame-Options = %q, want DENY", got)
	}
	if got := indexRec.Header().Get("Referrer-Policy"); got != "no-referrer" {
		t.Fatalf("Referrer-Policy = %q, want no-referrer", got)
	}
	if got := indexRec.Header().Get("Content-Security-Policy"); got != "frame-ancestors 'none'" {
		t.Fatalf("CSP = %q, want frame-ancestors 'none'", got)
	}

	dirReq := httptest.NewRequest(http.MethodGet, "/assets/", nil)
	dirReq.Host = "127.0.0.1:8080"
	dirRec := httptest.NewRecorder()
	handler.ServeHTTP(dirRec, dirReq)
	if dirRec.Code != http.StatusNotFound {
		t.Fatalf("GET /assets/ status = %d, want 404", dirRec.Code)
	}

	fileReq := httptest.NewRequest(http.MethodGet, "/assets/app.js", nil)
	fileReq.Host = "127.0.0.1:8080"
	fileRec := httptest.NewRecorder()
	handler.ServeHTTP(fileRec, fileReq)
	if fileRec.Code != http.StatusOK {
		t.Fatalf("GET /assets/app.js status = %d, want 200", fileRec.Code)
	}
	if got := fileRec.Header().Get("X-Frame-Options"); got != "DENY" {
		t.Fatalf("asset X-Frame-Options = %q, want DENY", got)
	}
}

func TestSetConnectionDeadlinesSupportedOnRealServer(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		setConnectionDeadlines(w, 2*time.Second)
		w.WriteHeader(http.StatusNoContent)
	}))
	defer srv.Close()

	resp, err := srv.Client().Get(srv.URL)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusNoContent {
		t.Fatalf("status = %d, want 204", resp.StatusCode)
	}
}
