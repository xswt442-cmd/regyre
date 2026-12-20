package httpapi

import (
	"bytes"
	"context"
	"database/sql"
	"database/sql/driver"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

const (
	testOwnerEmail    = "owner@example.test"
	testOwnerPassword = "synthetic-owner-password"
	testGatewaySecret = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff"
)

func TestHostedOwnerSessionLifecycle(t *testing.T) {
	gateway := testGateway()
	handler := Handler(nil, nil, nil, nil, gateway)

	login := hostedRequest(handler, http.MethodPost, "/api/session", `{"email":"owner@example.test","password":"synthetic-owner-password"}`)
	if login.Code != http.StatusNoContent {
		t.Fatalf("login status = %d, want %d: %s", login.Code, http.StatusNoContent, login.Body.String())
	}
	cookies := login.Result().Cookies()
	if len(cookies) != 1 {
		t.Fatalf("login cookies = %d, want 1", len(cookies))
	}
	cookie := cookies[0]
	if cookie.Name != ownerSessionCookieName || cookie.Value == "" {
		t.Fatalf("login cookie = %#v", cookie)
	}
	if cookie.Path != "/" || !cookie.HttpOnly || !cookie.Secure || cookie.SameSite != http.SameSiteLaxMode {
		t.Fatalf("login cookie attributes = %#v", cookie)
	}
	if cookie.MaxAge != int(ownerSessionLifetime/time.Second) {
		t.Fatalf("cookie MaxAge = %d, want %d", cookie.MaxAge, int(ownerSessionLifetime/time.Second))
	}
	remainingLifetime := time.Until(cookie.Expires)
	if remainingLifetime < ownerSessionLifetime-time.Minute || remainingLifetime > ownerSessionLifetime {
		t.Fatalf("cookie lifetime = %s, want %s", remainingLifetime, ownerSessionLifetime)
	}

	session := hostedRequestWithCookie(handler, http.MethodGet, "/api/session", "", cookie.Name+"="+cookie.Value)
	if session.Code != http.StatusNoContent {
		t.Fatalf("session status = %d, want %d: %s", session.Code, http.StatusNoContent, session.Body.String())
	}

	createBook := hostedRequestWithOrigin(handler, http.MethodPost, "/api/books", `{"title":"Anon","description":""}`, "", gateway.PublicOrigin)
	if createBook.Code != http.StatusUnauthorized {
		t.Fatalf("POST /api/books without cookie status = %d, want %d", createBook.Code, http.StatusUnauthorized)
	}

	otherAPI := hostedRequestWithCookie(
		handler,
		http.MethodGet,
		"/api/unknown",
		"",
		cookie.Name+"="+cookie.Value,
	)
	if otherAPI.Code != http.StatusNotFound {
		t.Fatalf("other API with cookie status = %d, want %d", otherAPI.Code, http.StatusNotFound)
	}

	logout := hostedRequestWithCookie(handler, http.MethodDelete, "/api/session", "", cookie.Name+"="+cookie.Value)
	if logout.Code != http.StatusNoContent {
		t.Fatalf("logout status = %d, want %d: %s", logout.Code, http.StatusNoContent, logout.Body.String())
	}
	cleared := logout.Result().Cookies()
	if len(cleared) != 1 || cleared[0].Name != ownerSessionCookieName || cleared[0].MaxAge >= 0 || !cleared[0].Expires.Before(time.Now()) {
		t.Fatalf("logout cookies = %#v", cleared)
	}

	// Leaked cookie issued before DELETE /api/session is immediately revoked server-side.
	replayed := hostedRequestWithCookie(handler, http.MethodGet, "/api/session", "", cookie.Name+"="+cookie.Value)
	if replayed.Code != http.StatusUnauthorized {
		t.Fatalf("replayed revoked cookie status = %d, want %d", replayed.Code, http.StatusUnauthorized)
	}
}

func TestHostedOwnerLoginRateLimitsFailures(t *testing.T) {
	now := time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)
	gateway := testGateway()
	gateway.now = func() time.Time { return now }
	handler := Handler(nil, nil, nil, nil, gateway)

	for i := 0; i < maxLoginFailures; i++ {
		resp := hostedRequest(handler, http.MethodPost, "/api/session", `{"email":"owner@example.test","password":"wrong-owner-password"}`)
		if resp.Code != http.StatusUnauthorized {
			t.Fatalf("attempt %d status = %d, want 401", i+1, resp.Code)
		}
	}
	blocked := hostedRequest(handler, http.MethodPost, "/api/session", `{"email":"owner@example.test","password":"synthetic-owner-password"}`)
	if blocked.Code != http.StatusTooManyRequests {
		t.Fatalf("blocked attempt status = %d, want 429", blocked.Code)
	}
	if blocked.Header().Get("Retry-After") == "" {
		t.Fatal("expected Retry-After header on rate-limited response")
	}

	now = now.Add(loginBlockDuration + time.Second)
	recovered := hostedRequest(handler, http.MethodPost, "/api/session", `{"email":"owner@example.test","password":"synthetic-owner-password"}`)
	if recovered.Code != http.StatusNoContent {
		t.Fatalf("post-cooldown login status = %d, want 204", recovered.Code)
	}
}

func TestHostedBoundaryBlocksDirectMuxRoutes(t *testing.T) {
	handler := Handler(nil, nil, nil, nil, testGateway())
	req := httptest.NewRequest(http.MethodGet, "https://origin.example.test/unknown-path", nil)
	req.Host = "origin.example.test"
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("direct origin hit without secret status = %d, want 401", rec.Code)
	}

	badHostReq := httptest.NewRequest(http.MethodGet, "https://evil.example.test/unknown-path", nil)
	badHostReq.Host = "evil.example.test"
	badHostReq.Header.Set(gatewaySecretHeader, testGatewaySecret)
	badHostRec := httptest.NewRecorder()
	handler.ServeHTTP(badHostRec, badHostReq)
	if badHostRec.Code != http.StatusForbidden {
		t.Fatalf("wrong Host hit status = %d, want 403", badHostRec.Code)
	}
}

func TestHostedOwnerLoginRejectsInvalidCredentials(t *testing.T) {
	handler := Handler(nil, nil, nil, nil, testGateway())
	for _, body := range []string{
		`{"email":"wrong@example.test","password":"synthetic-owner-password"}`,
		`{"email":"owner@example.test","password":"wrong-owner-password"}`,
	} {
		request := hostedRequest(handler, http.MethodPost, "/api/session", body)
		if request.Code != http.StatusUnauthorized {
			t.Fatalf("login status = %d, want %d", request.Code, http.StatusUnauthorized)
		}
		if cookies := request.Result().Cookies(); len(cookies) != 0 {
			t.Fatalf("login set cookies = %#v", cookies)
		}
	}
}

func TestHostedOwnerSessionRejectsInvalidTokens(t *testing.T) {
	gateway := testGateway()
	handler := Handler(nil, nil, nil, nil, gateway)
	expired := gateway.newOwnerSessionToken(time.Now().Add(-time.Second))
	for name, value := range map[string]string{
		"missing":   "",
		"malformed": "not-a-token",
		"expired":   expired,
		"tampered":  strings.TrimSuffix(expired, "0") + "1",
	} {
		t.Run(name, func(t *testing.T) {
			cookie := ""
			if value != "" {
				cookie = ownerSessionCookieName + "=" + value
			}
			request := hostedRequestWithCookie(handler, http.MethodGet, "/api/session", "", cookie)
			if request.Code != http.StatusUnauthorized {
				t.Fatalf("session status = %d, want %d", request.Code, http.StatusUnauthorized)
			}
		})
	}
}

func TestHostedOwnerSessionIsBoundToConfiguration(t *testing.T) {
	gateway := testGateway()
	login := hostedRequest(http.HandlerFunc(gateway.login), http.MethodPost, "/api/session", `{"email":"owner@example.test","password":"synthetic-owner-password"}`)
	cookies := login.Result().Cookies()
	if len(cookies) != 1 {
		t.Fatalf("login cookies = %d, want 1", len(cookies))
	}

	for name, mutate := range map[string]func(*Gateway){
		"email":          func(g *Gateway) { g.OwnerEmail = "changed@example.test" },
		"password":       func(g *Gateway) { g.OwnerPassword = "different-synthetic-password" },
		"gateway secret": func(g *Gateway) { g.Secret = strings.Repeat("10", 32) },
	} {
		t.Run(name, func(t *testing.T) {
			changed := testGateway()
			mutate(changed)
			request := httptest.NewRequest(http.MethodGet, "https://books.example.test/api/session", nil)
			request.Header.Set("Cookie", cookies[0].Name+"="+cookies[0].Value)
			response := httptest.NewRecorder()
			http.HandlerFunc(changed.readSession).ServeHTTP(response, request)
			if response.Code != http.StatusUnauthorized {
				t.Fatalf("session status = %d, want %d", response.Code, http.StatusUnauthorized)
			}
		})
	}
}

func TestGatewayProtectPreservesBoundaryChecks(t *testing.T) {
	gateway := testGateway()
	next := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get(gatewaySecretHeader) != "" || r.Header.Get(gatewayClientHeader) != "" {
			t.Error("gateway headers reached the protected handler")
		}
		w.WriteHeader(http.StatusNoContent)
	})
	handler := gateway.protect("owner", next)

	tests := []struct {
		name   string
		method string
		host   string
		secret string
		client string
		origin string
		want   int
	}{
		{name: "valid", method: http.MethodGet, host: "origin.example.test", secret: testGatewaySecret, client: "owner", want: http.StatusNoContent},
		{name: "invalid host", method: http.MethodGet, host: "attacker.example.test", secret: testGatewaySecret, client: "owner", want: http.StatusForbidden},
		{name: "missing secret", method: http.MethodGet, host: "origin.example.test", client: "owner", want: http.StatusUnauthorized},
		{name: "wrong secret", method: http.MethodGet, host: "origin.example.test", secret: strings.Repeat("0", 64), client: "owner", want: http.StatusUnauthorized},
		{name: "wrong client", method: http.MethodGet, host: "origin.example.test", secret: testGatewaySecret, client: "agent", want: http.StatusForbidden},
		{name: "missing origin", method: http.MethodPost, host: "origin.example.test", secret: testGatewaySecret, client: "owner", want: http.StatusForbidden},
		{name: "wrong origin", method: http.MethodPost, host: "origin.example.test", secret: testGatewaySecret, client: "owner", origin: "https://attacker.example.test", want: http.StatusForbidden},
		{name: "valid origin", method: http.MethodPost, host: "origin.example.test", secret: testGatewaySecret, client: "owner", origin: gateway.PublicOrigin, want: http.StatusNoContent},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			request := httptest.NewRequest(test.method, "https://origin.example.test/api/books", nil)
			request.Host = test.host
			if test.secret != "" {
				request.Header.Set(gatewaySecretHeader, test.secret)
			}
			if test.client != "" {
				request.Header.Set(gatewayClientHeader, test.client)
			}
			if test.origin != "" {
				request.Header.Set("Origin", test.origin)
			}
			response := httptest.NewRecorder()
			handler.ServeHTTP(response, request)
			if response.Code != test.want {
				t.Fatalf("status = %d, want %d", response.Code, test.want)
			}
		})
	}
}

func TestHostedReadyAndMCPDoNotRequireOwnerSession(t *testing.T) {
	gateway := testGateway()
	mcpHandler := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	})
	handler := Handler(nil, sql.OpenDB(failingConnector{}).PingContext, nil, mcpHandler, gateway)

	ready := hostedRequest(handler, http.MethodGet, "/readyz", "")
	if ready.Code != http.StatusServiceUnavailable {
		t.Fatalf("ready status = %d, want %d", ready.Code, http.StatusServiceUnavailable)
	}

	mcp := hostedRequestForClient(handler, "agent", http.MethodPost, "/mcp", "")
	if mcp.Code != http.StatusNoContent {
		t.Fatalf("MCP status = %d, want %d", mcp.Code, http.StatusNoContent)
	}
}

func hostedRequest(handler http.Handler, method, path, body string) *httptest.ResponseRecorder {
	return hostedRequestWithCookie(handler, method, path, body, "")
}

func hostedRequestForClient(handler http.Handler, client, method, path, body string) *httptest.ResponseRecorder {
	return hostedRequestForClientWithCookie(handler, client, method, path, body, "")
}

func hostedRequestWithCookie(handler http.Handler, method, path, body, cookie string) *httptest.ResponseRecorder {
	return hostedRequestForClientWithCookie(handler, "owner", method, path, body, cookie)
}

func hostedRequestForClientWithCookie(handler http.Handler, client, method, path, body, cookie string) *httptest.ResponseRecorder {
	request := httptest.NewRequest(method, "https://origin.example.test"+path, bytes.NewBufferString(body))
	request.Host = "origin.example.test"
	request.Header.Set(gatewaySecretHeader, testGatewaySecret)
	request.Header.Set(gatewayClientHeader, client)
	if cookie != "" {
		request.Header.Set("Cookie", cookie)
	}
	if body != "" {
		request.Header.Set("Content-Type", "application/json")
	}
	if method == http.MethodPost || method == http.MethodDelete {
		request.Header.Set("Origin", "https://books.example.test")
	}
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	return response
}

func testGateway() *Gateway {
	return &Gateway{
		PublicOrigin:  "https://books.example.test",
		OriginHost:    "origin.example.test",
		Secret:        testGatewaySecret,
		OwnerEmail:    testOwnerEmail,
		OwnerPassword: testOwnerPassword,
	}
}

type failingSessionStore struct{}

func (failingSessionStore) OwnerSessionEpoch(context.Context) (int64, error) {
	return 0, errors.New("epoch store down")
}

func (failingSessionStore) RotateOwnerSessionEpoch(context.Context) (int64, error) {
	return 0, errors.New("epoch store down")
}

func TestHostedSessionStoreFailureReturns503InsteadOf401OrFallback(t *testing.T) {
	validGateway := testGateway()
	validHandler := Handler(nil, nil, nil, nil, validGateway)
	login := hostedRequest(validHandler, http.MethodPost, "/api/session", `{"email":"owner@example.test","password":"synthetic-owner-password"}`)
	if login.Code != http.StatusNoContent {
		t.Fatalf("login status = %d, want 204", login.Code)
	}
	cookie := login.Result().Cookies()[0]

	failingGateway := testGateway()
	failingGateway.SessionStore = failingSessionStore{}
	handler := Handler(nil, nil, nil, nil, failingGateway)

	for _, tc := range []struct {
		method string
		path   string
	}{
		{http.MethodGet, "/api/session"},
		{http.MethodDelete, "/api/session"},
		{http.MethodGet, "/api/books"},
		{http.MethodPost, "/api/books"},
	} {
		resp := hostedRequestWithCookie(handler, tc.method, tc.path, "", cookie.Name+"="+cookie.Value)
		if resp.Code != http.StatusServiceUnavailable {
			t.Fatalf("%s %s with failing session store status = %d, want 503", tc.method, tc.path, resp.Code)
		}
	}
}

func TestHostedLoginRateLimitIgnoresXForwardedForAndBoundsMap(t *testing.T) {
	now := time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)
	gateway := testGateway()
	gateway.now = func() time.Time { return now }
	handler := Handler(nil, nil, nil, nil, gateway)

	// Spoofing X-Forwarded-For cannot evade rate limit for the same trusted X-Regyre-Client-IP.
	for i := 0; i < maxLoginFailures; i++ {
		req := httptest.NewRequest(http.MethodPost, "https://origin.example.test/api/session", bytes.NewBufferString(`{"email":"owner@example.test","password":"example-wrong-password-123456"}`))
		req.Host = "origin.example.test"
		req.Header.Set(gatewaySecretHeader, testGatewaySecret)
		req.Header.Set(gatewayClientHeader, "owner")
		req.Header.Set(gatewayClientIPHeader, "198.51.100.10")
		req.Header.Set("X-Forwarded-For", "203.0.113."+string(rune('1'+i)))
		req.Header.Set("Origin", gateway.PublicOrigin)
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("attempt %d status = %d, want 401", i+1, rec.Code)
		}
	}
	blockedReq := httptest.NewRequest(http.MethodPost, "https://origin.example.test/api/session", bytes.NewBufferString(`{"email":"owner@example.test","password":"synthetic-owner-password"}`))
	blockedReq.Host = "origin.example.test"
	blockedReq.Header.Set(gatewaySecretHeader, testGatewaySecret)
	blockedReq.Header.Set(gatewayClientHeader, "owner")
	blockedReq.Header.Set(gatewayClientIPHeader, "198.51.100.10")
	blockedReq.Header.Set("X-Forwarded-For", "203.0.113.250")
	blockedReq.Header.Set("Origin", gateway.PublicOrigin)
	blockedReq.Header.Set("Content-Type", "application/json")
	blockedRec := httptest.NewRecorder()
	handler.ServeHTTP(blockedRec, blockedReq)
	if blockedRec.Code != http.StatusTooManyRequests {
		t.Fatalf("spoofed XFF status = %d, want 429", blockedRec.Code)
	}

	// Recording > maxLoginFailureEntries distinct IPs keeps loginFailures bounded.
	for i := 0; i < maxLoginFailureEntries+50; i++ {
		gateway.recordLoginFailure("ip-"+string(rune(i/100+'A'))+"-"+string(rune(i%100)), now)
	}
	if len(gateway.loginFailures) > maxLoginFailureEntries {
		t.Fatalf("loginFailures size = %d, want <= %d", len(gateway.loginFailures), maxLoginFailureEntries)
	}
}

type failingConnector struct{}

func (failingConnector) Connect(context.Context) (driver.Conn, error) {
	return nil, errors.New("test database unavailable")
}

func (failingConnector) Driver() driver.Driver {
	return failingDriver{}
}

type failingDriver struct{}

func (failingDriver) Open(string) (driver.Conn, error) {
	return nil, errors.New("test database unavailable")
}
