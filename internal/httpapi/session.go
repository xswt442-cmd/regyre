package httpapi

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"log"
	"net"
	"net/http"
	"strconv"
	"strings"
	"time"
)

const (
	ownerSessionCookieName = "__Host-regyre"
	ownerSessionContext    = "regyre-owner-session-v1"
	ownerSessionLifetime   = 30 * 24 * time.Hour

	maxLoginFailures   = 5
	loginFailureWindow = 15 * time.Minute
	loginBlockDuration = 5 * time.Minute
)

func (g *Gateway) sessionHandler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("POST /api/session", g.login)
	mux.HandleFunc("GET /api/session", g.readSession)
	mux.HandleFunc("DELETE /api/session", g.logout)
	return mux
}

func (g *Gateway) login(w http.ResponseWriter, r *http.Request) {
	now := g.currentTime()
	clientKey := loginClientKey(r)
	if retryAfter, blocked := g.loginBlocked(clientKey, now); blocked {
		seconds := int(retryAfter.Seconds())
		if seconds < 1 {
			seconds = 1
		}
		w.Header().Set("Retry-After", strconv.Itoa(seconds))
		writeJSON(w, http.StatusTooManyRequests, errorBody{
			Code:  "rate_limited",
			Error: "too many failed login attempts; try again later",
		})
		return
	}

	var input struct {
		Email    string `json:"email"`
		Password string `json:"password"`
	}
	if !decode(w, r, &input) {
		return
	}

	emailMatches := constantTimeStringEqual(strings.TrimSpace(input.Email), g.OwnerEmail)
	passwordMatches := constantTimeStringEqual(input.Password, g.OwnerPassword)
	if !emailMatches || !passwordMatches {
		g.recordLoginFailure(clientKey, now)
		writeJSON(w, http.StatusUnauthorized, errorBody{Code: "unauthorized", Error: "invalid owner credentials"})
		return
	}
	g.clearLoginFailures(clientKey)

	epoch, err := g.currentSessionEpoch(r.Context())
	if err != nil {
		log.Printf("read session epoch on login: %v", err)
		writeJSON(w, http.StatusServiceUnavailable, errorBody{Code: "unavailable", Error: "service unavailable"})
		return
	}
	expires := now.Add(ownerSessionLifetime)
	http.SetCookie(w, &http.Cookie{
		Name:     ownerSessionCookieName,
		Value:    g.newOwnerSessionTokenWithEpoch(expires, epoch),
		Path:     "/",
		Expires:  expires.UTC(),
		MaxAge:   int(ownerSessionLifetime / time.Second),
		HttpOnly: true,
		Secure:   true,
		SameSite: http.SameSiteLaxMode,
	})
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusNoContent)
}

func (g *Gateway) readSession(w http.ResponseWriter, r *http.Request) {
	if !g.hasValidOwnerSession(r) {
		writeJSON(w, http.StatusUnauthorized, errorBody{Code: "unauthorized", Error: "owner session required"})
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusNoContent)
}

func (g *Gateway) logout(w http.ResponseWriter, r *http.Request) {
	if g.hasValidOwnerSession(r) {
		if _, err := g.rotateSessionEpoch(r.Context()); err != nil {
			log.Printf("rotate session epoch on logout: %v", err)
			writeJSON(w, http.StatusServiceUnavailable, errorBody{Code: "unavailable", Error: "service unavailable"})
			return
		}
	}
	http.SetCookie(w, &http.Cookie{
		Name:     ownerSessionCookieName,
		Value:    "",
		Path:     "/",
		Expires:  time.Unix(1, 0).UTC(),
		MaxAge:   -1,
		HttpOnly: true,
		Secure:   true,
		SameSite: http.SameSiteLaxMode,
	})
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusNoContent)
}

func (g *Gateway) hasValidOwnerSession(r *http.Request) bool {
	value, ok := ownerSessionCookie(r)
	if !ok {
		return false
	}
	return g.validOwnerSessionToken(r.Context(), value, g.currentTime())
}

func (g *Gateway) currentSessionEpoch(ctx context.Context) (int64, error) {
	if g.SessionStore != nil {
		return g.SessionStore.OwnerSessionEpoch(ctx)
	}
	return g.memEpoch.Load() + 1, nil
}

func (g *Gateway) rotateSessionEpoch(ctx context.Context) (int64, error) {
	if g.SessionStore != nil {
		return g.SessionStore.RotateOwnerSessionEpoch(ctx)
	}
	return g.memEpoch.Add(1) + 1, nil
}

func (g *Gateway) newOwnerSessionTokenWithEpoch(expires time.Time, epoch int64) string {
	payload := strconv.FormatInt(expires.Unix(), 10) + "." + strconv.FormatInt(epoch, 10)
	signature := g.signOwnerSession(payload)
	return payload + "." + base64.RawURLEncoding.EncodeToString(signature)
}

func (g *Gateway) newOwnerSessionToken(expires time.Time) string {
	epoch, err := g.currentSessionEpoch(context.Background())
	if err != nil {
		epoch = 0
	}
	return g.newOwnerSessionTokenWithEpoch(expires, epoch)
}

func (g *Gateway) validOwnerSessionToken(ctx context.Context, value string, now time.Time) bool {
	if len(value) > 160 {
		return false
	}
	firstDot := strings.IndexByte(value, '.')
	lastDot := strings.LastIndexByte(value, '.')
	if firstDot <= 0 || lastDot <= firstDot {
		return false
	}
	payload := value[:lastDot]
	encodedSignature := value[lastDot+1:]
	if encodedSignature == "" || strings.Contains(encodedSignature, ".") {
		return false
	}
	expiresPart, epochPart, ok := strings.Cut(payload, ".")
	if !ok || expiresPart == "" || epochPart == "" {
		return false
	}
	expiresUnix, err := strconv.ParseInt(expiresPart, 10, 64)
	if err != nil {
		return false
	}
	tokenEpoch, err := strconv.ParseInt(epochPart, 10, 64)
	if err != nil || tokenEpoch < 1 {
		return false
	}
	signature, err := base64.RawURLEncoding.DecodeString(encodedSignature)
	if err != nil || len(signature) != sha256.Size {
		return false
	}
	if !hmac.Equal(signature, g.signOwnerSession(payload)) {
		return false
	}
	if !now.Before(time.Unix(expiresUnix, 0)) {
		return false
	}
	currentEpoch, err := g.currentSessionEpoch(ctx)
	if err != nil || currentEpoch < 1 {
		return false
	}
	return tokenEpoch == currentEpoch
}

func (g *Gateway) signOwnerSession(payload string) []byte {
	key := g.ownerSessionKey()
	mac := hmac.New(sha256.New, key[:])
	mac.Write([]byte(ownerSessionContext))
	mac.Write([]byte{0})
	mac.Write([]byte(payload))
	return mac.Sum(nil)
}

func (g *Gateway) ownerSessionKey() [sha256.Size]byte {
	mac := hmac.New(sha256.New, []byte(g.OwnerPassword))
	mac.Write([]byte(ownerSessionContext))
	mac.Write([]byte{0})
	mac.Write([]byte(g.OwnerEmail))
	mac.Write([]byte{0})
	mac.Write([]byte(g.Secret))

	var key [sha256.Size]byte
	copy(key[:], mac.Sum(nil))
	return key
}

func (g *Gateway) loginBlocked(key string, now time.Time) (time.Duration, bool) {
	g.loginMu.Lock()
	defer g.loginMu.Unlock()
	if g.loginFailures == nil {
		return 0, false
	}
	state, exists := g.loginFailures[key]
	if !exists || state.blockedUntil.IsZero() {
		return 0, false
	}
	if !now.Before(state.blockedUntil) {
		delete(g.loginFailures, key)
		return 0, false
	}
	return state.blockedUntil.Sub(now), true
}

func (g *Gateway) recordLoginFailure(key string, now time.Time) {
	g.loginMu.Lock()
	defer g.loginMu.Unlock()
	if g.loginFailures == nil {
		g.loginFailures = make(map[string]loginAttemptState)
	}
	state := g.loginFailures[key]
	if state.windowStart.IsZero() || now.Sub(state.windowStart) > loginFailureWindow {
		state = loginAttemptState{windowStart: now, failures: 1}
	} else {
		state.failures++
	}
	if state.failures >= maxLoginFailures {
		state.blockedUntil = now.Add(loginBlockDuration)
	}
	g.loginFailures[key] = state
}

func (g *Gateway) clearLoginFailures(key string) {
	g.loginMu.Lock()
	defer g.loginMu.Unlock()
	delete(g.loginFailures, key)
}

func loginClientKey(r *http.Request) string {
	if cfIP := strings.TrimSpace(r.Header.Get("CF-Connecting-IP")); cfIP != "" {
		return cfIP
	}
	if forwarded := strings.TrimSpace(r.Header.Get("X-Forwarded-For")); forwarded != "" {
		first, _, _ := strings.Cut(forwarded, ",")
		if trimmed := strings.TrimSpace(first); trimmed != "" {
			return trimmed
		}
	}
	if host, _, err := net.SplitHostPort(strings.TrimSpace(r.RemoteAddr)); err == nil && host != "" {
		return host
	}
	if trimmed := strings.TrimSpace(r.RemoteAddr); trimmed != "" {
		return trimmed
	}
	return "default"
}

func ownerSessionCookie(r *http.Request) (string, bool) {
	var value string
	count := 0
	for _, cookie := range r.Cookies() {
		if cookie.Name == ownerSessionCookieName {
			value = cookie.Value
			count++
		}
	}
	return value, count == 1
}

func constantTimeStringEqual(left, right string) bool {
	leftHash := sha256.Sum256([]byte(left))
	rightHash := sha256.Sum256([]byte(right))
	return subtle.ConstantTimeCompare(leftHash[:], rightHash[:]) == 1
}
