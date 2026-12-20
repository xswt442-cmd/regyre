package httpapi

import (
	"context"
	"crypto/subtle"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

const (
	gatewaySecretHeader   = "X-Regyre-Gateway-Secret"
	gatewayClientHeader   = "X-Regyre-Client"
	gatewayClientIPHeader = "X-Regyre-Client-IP"
)

type trustedClientIPKey struct{}

func withTrustedClientIP(ctx context.Context, ip string) context.Context {
	if ip == "" {
		return ctx
	}
	return context.WithValue(ctx, trustedClientIPKey{}, ip)
}

func trustedClientIP(ctx context.Context) string {
	ip, _ := ctx.Value(trustedClientIPKey{}).(string)
	return ip
}

type OwnerSessionStore interface {
	OwnerSessionEpoch(ctx context.Context) (int64, error)
	RotateOwnerSessionEpoch(ctx context.Context) (int64, error)
}

type loginAttemptState struct {
	failures     int
	windowStart  time.Time
	blockedUntil time.Time
}

type globalLoginState struct {
	failures     int
	strikes      int
	windowStart  time.Time
	blockedUntil time.Time
	lastFailure  time.Time
}

type Gateway struct {
	PublicOrigin  string
	OriginHost    string
	Secret        string
	OwnerEmail    string
	OwnerPassword string
	SessionStore  OwnerSessionStore

	memEpoch      atomic.Int64
	loginMu       sync.Mutex
	loginFailures map[string]loginAttemptState
	globalLogin   globalLoginState
	now           func() time.Time
}

func (g *Gateway) currentTime() time.Time {
	if g.now != nil {
		return g.now()
	}
	return time.Now()
}

func (g *Gateway) protectBoundary(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		if !strings.EqualFold(r.Host, g.OriginHost) {
			writeJSON(w, http.StatusForbidden, errorBody{Code: "forbidden", Error: "invalid Host"})
			return
		}
		secrets := r.Header.Values(gatewaySecretHeader)
		if len(secrets) != 1 || subtle.ConstantTimeCompare([]byte(secrets[0]), []byte(g.Secret)) != 1 {
			writeJSON(w, http.StatusUnauthorized, errorBody{Code: "unauthorized", Error: "gateway authentication required"})
			return
		}
		next.ServeHTTP(w, r)
	})
}

func (g *Gateway) protect(client string, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		if !strings.EqualFold(r.Host, g.OriginHost) {
			writeJSON(w, http.StatusForbidden, errorBody{Code: "forbidden", Error: "invalid Host"})
			return
		}
		secrets := r.Header.Values(gatewaySecretHeader)
		if len(secrets) != 1 || subtle.ConstantTimeCompare([]byte(secrets[0]), []byte(g.Secret)) != 1 {
			writeJSON(w, http.StatusUnauthorized, errorBody{Code: "unauthorized", Error: "gateway authentication required"})
			return
		}
		clients := r.Header.Values(gatewayClientHeader)
		if len(clients) != 1 || clients[0] != client {
			writeJSON(w, http.StatusForbidden, errorBody{Code: "forbidden", Error: "client is not allowed"})
			return
		}
		origins := r.Header.Values("Origin")
		requireOrigin := client == "owner" && r.Method != http.MethodGet && r.Method != http.MethodHead
		if (len(origins) == 0 && requireOrigin) || len(origins) > 1 || (len(origins) == 1 && origins[0] != g.PublicOrigin) {
			writeJSON(w, http.StatusForbidden, errorBody{Code: "forbidden", Error: "origin is not allowed"})
			return
		}
		clientIP := strings.TrimSpace(r.Header.Get(gatewayClientIPHeader))
		r.Header.Del(gatewaySecretHeader)
		r.Header.Del(gatewayClientHeader)
		r.Header.Del(gatewayClientIPHeader)
		if clientIP != "" {
			r = r.WithContext(withTrustedClientIP(r.Context(), clientIP))
		}
		next.ServeHTTP(w, r)
	})
}
