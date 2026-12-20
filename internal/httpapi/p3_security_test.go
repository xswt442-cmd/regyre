package httpapi

import (
	"context"
	"errors"
	"io"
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
	serverReadErr := make(chan error, 1)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/slow" {
			setConnectionDeadlines(w, 120*time.Millisecond)
			_, err := io.ReadAll(r.Body)
			serverReadErr <- err
			if err == nil {
				w.WriteHeader(http.StatusOK)
				return
			}
			w.Header().Set("Connection", "close")
			w.WriteHeader(http.StatusRequestTimeout)
			return
		}
		if r.URL.Path == "/mcp" {
			// /mcp must not get non-streaming deadline applied by API wrapper.
			_, _ = io.ReadAll(r.Body)
			w.WriteHeader(http.StatusNoContent)
			return
		}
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

	pr, pw := io.Pipe()
	defer pw.Close()
	req, err := http.NewRequest(http.MethodPost, srv.URL+"/slow", pr)
	if err != nil {
		t.Fatal(err)
	}
	slowDone := make(chan int, 1)
	go func() {
		r, err := srv.Client().Do(req)
		if err != nil {
			slowDone <- -1
			return
		}
		defer r.Body.Close()
		slowDone <- r.StatusCode
	}()
	select {
	case readErr := <-serverReadErr:
		if readErr == nil {
			t.Fatal("expected slow request body read to time out")
		}
		_ = pw.Close()
	case <-time.After(2 * time.Second):
		_ = pw.Close()
		t.Fatal("slow request body did not abort within deadline")
	}
	<-slowDone

	mcpPR, mcpPW := io.Pipe()
	mcpReq, err := http.NewRequest(http.MethodPost, srv.URL+"/mcp", mcpPR)
	if err != nil {
		t.Fatal(err)
	}
	go func() {
		time.Sleep(180 * time.Millisecond)
		_, _ = mcpPW.Write([]byte(`{}`))
		_ = mcpPW.Close()
	}()
	mcpResp, err := srv.Client().Do(mcpReq)
	if err != nil {
		t.Fatalf("mcp request unexpectedly failed: %v", err)
	}
	defer mcpResp.Body.Close()
	if mcpResp.StatusCode != http.StatusNoContent {
		t.Fatalf("mcp status = %d, want 204", mcpResp.StatusCode)
	}
}

func TestForkBranchRejectsZeroExpectedRevision(t *testing.T) {
	ctx := t.Context()
	db, err := sqlite.Open(t.TempDir() + "/fork.db")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := sqlite.Migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	svc := app.New(sqlite.NewStore(db))
	book, err := svc.CreateBook(ctx, "Fork Zero", "")
	if err != nil {
		t.Fatal(err)
	}
	handler := Handler(svc, db.PingContext, nil, http.NotFoundHandler(), nil)
	req := httptest.NewRequest(http.MethodPost, "/api/books/"+book.ID+"/branches/"+book.BaselineBranchID+"/forks", strings.NewReader(`{"name":"F","hypothesis":"h","eventId":"00000000-0000-4000-8000-000000000001","expectedRevision":0}`))
	req.Host = "127.0.0.1:8080"
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expectedRevision=0 status = %d, want 400 (body=%s)", rec.Code, rec.Body.String())
	}
}

func TestGlobalLoginMultiTierBackoffAndDecay(t *testing.T) {
	now := time.Date(2026, 12, 20, 12, 0, 0, 0, time.UTC)
	gateway := testGateway()

	triggerLock := func(keyPrefix string) time.Duration {
		for i := range maxGlobalLoginFailures {
			gateway.recordLoginFailure(keyPrefix+string(rune('a'+i)), now)
		}
		d, blocked := gateway.loginBlocked("probe", now)
		if !blocked {
			t.Fatalf("expected global login blocked after %d failures", maxGlobalLoginFailures)
		}
		return d
	}

	// Tier 1: 1m
	if d := triggerLock("t1-"); d != 1*time.Minute {
		t.Fatalf("tier 1 backoff = %v, want 1m", d)
	}
	// Concurrent failures during active block must NOT escalate strikes.
	gateway.recordLoginFailure("during-lock", now.Add(10*time.Second))
	if gateway.globalLogin.strikes != 1 {
		t.Fatalf("strikes escalated during active lockout: got %d, want 1", gateway.globalLogin.strikes)
	}

	// Tier 2: 5m after tier 1 expires
	now = now.Add(2 * time.Minute)
	_, _ = gateway.loginBlocked("probe", now)
	if d := triggerLock("t2-"); d != 5*time.Minute {
		t.Fatalf("tier 2 backoff = %v, want 5m", d)
	}

	// Tier 3: 15m after tier 2 expires
	now = now.Add(6 * time.Minute)
	_, _ = gateway.loginBlocked("probe", now)
	if d := triggerLock("t3-"); d != 15*time.Minute {
		t.Fatalf("tier 3 backoff = %v, want 15m", d)
	}

	// Strikes stay capped at len(globalLoginBackoffs).
	if gateway.globalLogin.strikes > len(globalLoginBackoffs) {
		t.Fatalf("strikes exceeded cap: got %d, max %d", gateway.globalLogin.strikes, len(globalLoginBackoffs))
	}

	// After 1 hour of quiet, strikes decay back to 0 (tier 1 = 1m).
	now = now.Add(61 * time.Minute)
	_, _ = gateway.loginBlocked("probe", now)
	if d := triggerLock("t4-"); d != 1*time.Minute {
		t.Fatalf("post-decay backoff = %v, want 1m", d)
	}
}
