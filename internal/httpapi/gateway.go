package httpapi

import (
	"crypto/subtle"
	"net/http"
	"strings"
)

const (
	gatewaySecretHeader = "X-Regyre-Gateway-Secret"
	gatewayClientHeader = "X-Regyre-Client"
)

type Gateway struct {
	PublicOrigin  string
	OriginHost    string
	Secret        string
	OwnerEmail    string
	OwnerPassword string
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
		r.Header.Del(gatewaySecretHeader)
		r.Header.Del(gatewayClientHeader)
		next.ServeHTTP(w, r)
	})
}
