package httpapi

import (
	"crypto/hmac"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"net/http"
	"strconv"
	"strings"
	"time"
)

const (
	ownerSessionCookieName = "__Host-regyre"
	ownerSessionContext    = "regyre-owner-session-v1"
	ownerSessionLifetime   = 30 * 24 * time.Hour
)

func (g *Gateway) sessionHandler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("POST /api/session", g.login)
	mux.HandleFunc("GET /api/session", g.readSession)
	mux.HandleFunc("DELETE /api/session", g.logout)
	return mux
}

func (g *Gateway) login(w http.ResponseWriter, r *http.Request) {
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
		writeJSON(w, http.StatusUnauthorized, errorBody{Code: "unauthorized", Error: "invalid owner credentials"})
		return
	}

	now := time.Now()
	expires := now.Add(ownerSessionLifetime)
	http.SetCookie(w, &http.Cookie{
		Name:     ownerSessionCookieName,
		Value:    g.newOwnerSessionToken(expires),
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
	value, ok := ownerSessionCookie(r)
	if !ok || !g.validOwnerSessionToken(value, time.Now()) {
		writeJSON(w, http.StatusUnauthorized, errorBody{Code: "unauthorized", Error: "owner session required"})
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusNoContent)
}

func (g *Gateway) logout(w http.ResponseWriter, _ *http.Request) {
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
	return ok && g.validOwnerSessionToken(value, time.Now())
}

func (g *Gateway) requireOwnerSession(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !g.hasValidOwnerSession(r) {
			writeJSON(w, http.StatusUnauthorized, errorBody{Code: "unauthorized", Error: "owner session required"})
			return
		}
		next.ServeHTTP(w, r)
	})
}

func (g *Gateway) newOwnerSessionToken(expires time.Time) string {
	payload := strconv.FormatInt(expires.Unix(), 10)
	signature := g.signOwnerSession(payload)
	return payload + "." + base64.RawURLEncoding.EncodeToString(signature)
}

func (g *Gateway) validOwnerSessionToken(value string, now time.Time) bool {
	if len(value) > 128 {
		return false
	}
	payload, encodedSignature, ok := strings.Cut(value, ".")
	if !ok || payload == "" || encodedSignature == "" || strings.Contains(encodedSignature, ".") {
		return false
	}
	expiresUnix, err := strconv.ParseInt(payload, 10, 64)
	if err != nil {
		return false
	}
	signature, err := base64.RawURLEncoding.DecodeString(encodedSignature)
	if err != nil || len(signature) != sha256.Size {
		return false
	}
	if !hmac.Equal(signature, g.signOwnerSession(payload)) {
		return false
	}
	return now.Before(time.Unix(expiresUnix, 0))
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
