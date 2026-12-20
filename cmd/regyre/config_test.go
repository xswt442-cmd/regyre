package main

import (
	"net/http"
	"net/http/httptest"
	"reflect"
	"strconv"
	"strings"
	"testing"
)

func TestLoadServerConfigDefaultsToLocal(t *testing.T) {
	clearServerConfigEnvironment(t)

	config, err := loadServerConfig()
	if err != nil {
		t.Fatalf("loadServerConfig() error = %v", err)
	}
	want := serverConfig{Addr: defaultServerAddr}
	if !reflect.DeepEqual(config, want) {
		t.Fatalf("loadServerConfig() = %#v, want %#v", config, want)
	}
}

func TestLoadServerConfigLocalAcceptsLoopbackAndIgnoresHostedValues(t *testing.T) {
	tests := []string{
		"127.0.0.1:0",
		"[::1]:8080",
	}
	for _, addr := range tests {
		t.Run(addr, func(t *testing.T) {
			clearServerConfigEnvironment(t)
			t.Setenv("REGYRE_ADDR", addr)
			t.Setenv("REGYRE_PUBLIC_ORIGIN", "not a URL")
			t.Setenv("REGYRE_ORIGIN_HOST", "invalid host")
			t.Setenv("REGYRE_GATEWAY_SECRET", "not a secret")
			t.Setenv("REGYRE_OWNER_EMAIL", "")
			t.Setenv("REGYRE_OWNER_PASSWORD", "short")

			config, err := loadServerConfig()
			if err != nil {
				t.Fatalf("loadServerConfig() error = %v", err)
			}
			want := serverConfig{Addr: addr}
			if !reflect.DeepEqual(config, want) {
				t.Fatalf("loadServerConfig() = %#v, want %#v", config, want)
			}
		})
	}
}

func TestLoadServerConfigHosted(t *testing.T) {
	clearServerConfigEnvironment(t)
	t.Setenv("REGYRE_MODE", "hosted")
	t.Setenv("REGYRE_ADDR", "127.0.0.1:0")
	t.Setenv("REGYRE_PUBLIC_ORIGIN", "https://Books.Example.com:8443/")
	t.Setenv("REGYRE_ORIGIN_HOST", "ORIGIN.Example.com")
	t.Setenv("REGYRE_GATEWAY_SECRET", strings.Repeat("ab", 32))
	t.Setenv("REGYRE_OWNER_EMAIL", "owner@example.test")
	t.Setenv("REGYRE_OWNER_PASSWORD", "synthetic-owner-password")

	config, err := loadServerConfig()
	if err != nil {
		t.Fatalf("loadServerConfig() error = %v", err)
	}
	want := serverConfig{
		Addr:          "127.0.0.1:0",
		Hosted:        true,
		PublicOrigin:  "https://books.example.com:8443",
		OriginHost:    "origin.example.com",
		GatewaySecret: strings.Repeat("ab", 32),
		OwnerEmail:    "owner@example.test",
		OwnerPassword: "synthetic-owner-password",
	}
	if !reflect.DeepEqual(config, want) {
		t.Fatalf("loadServerConfig() = %#v, want %#v", config, want)
	}
}

func TestLoadServerConfigRejectsInvalidModeAndAddress(t *testing.T) {
	tests := []struct {
		name string
		mode string
		addr string
	}{
		{name: "invalid mode", mode: "production", addr: "127.0.0.1:8080"},
		{name: "non-loopback address", addr: "192.0.2.1:8080"},
		{name: "hostname address", addr: "localhost:8080"},
		{name: "named port", addr: "127.0.0.1:http"},
		{name: "port out of range", addr: "127.0.0.1:65536"},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			clearServerConfigEnvironment(t)
			t.Setenv("REGYRE_MODE", test.mode)
			t.Setenv("REGYRE_ADDR", test.addr)

			if _, err := loadServerConfig(); err == nil {
				t.Fatal("loadServerConfig() error = nil, want error")
			}
		})
	}
}

func TestLoadServerConfigRejectsIncompleteHostedConfig(t *testing.T) {
	tests := []struct {
		name  string
		unset string
	}{
		{name: "public origin", unset: "REGYRE_PUBLIC_ORIGIN"},
		{name: "origin host", unset: "REGYRE_ORIGIN_HOST"},
		{name: "gateway secret", unset: "REGYRE_GATEWAY_SECRET"},
		{name: "owner email", unset: "REGYRE_OWNER_EMAIL"},
		{name: "owner password", unset: "REGYRE_OWNER_PASSWORD"},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			setValidHostedEnvironment(t)
			t.Setenv(test.unset, "")

			if _, err := loadServerConfig(); err == nil {
				t.Fatal("loadServerConfig() error = nil, want error")
			}
		})
	}
}

func TestLoadServerConfigRejectsInvalidPublicOrigins(t *testing.T) {
	tests := []string{
		"http://books.example.com",
		"https://user@books.example.com",
		"https://books.example.com/path",
		"https://books.example.com//",
		"https://books.example.com?",
		"https://books.example.com#",
		"https://books.example.com:443",
		"https://books.example.com:0",
		"https://127.0.0.1",
		"https://localhost",
		"https://-books.example.com",
		"https://books.example.com.",
	}
	for _, publicOrigin := range tests {
		t.Run(publicOrigin, func(t *testing.T) {
			setValidHostedEnvironment(t)
			t.Setenv("REGYRE_PUBLIC_ORIGIN", publicOrigin)

			if _, err := loadServerConfig(); err == nil {
				t.Fatal("loadServerConfig() error = nil, want error")
			}
		})
	}
}

func TestLoadServerConfigRejectsInvalidOriginHost(t *testing.T) {
	tests := []string{
		"books.example.com",
		"origin.example.com:8443",
		"https://origin.example.com",
		"*.example.com",
	}
	for _, originHost := range tests {
		t.Run(originHost, func(t *testing.T) {
			setValidHostedEnvironment(t)
			t.Setenv("REGYRE_ORIGIN_HOST", originHost)

			if _, err := loadServerConfig(); err == nil {
				t.Fatal("loadServerConfig() error = nil, want error")
			}
		})
	}
}

func TestLoadServerConfigRejectsInvalidGatewaySecretWithoutLeakingIt(t *testing.T) {
	tests := []string{
		strings.Repeat("a", 63),
		strings.Repeat("a", 65),
		strings.Repeat("A", 64),
		"secret-value-" + strings.Repeat("z", 51),
	}
	for _, gatewaySecret := range tests {
		t.Run(gatewaySecret[:8], func(t *testing.T) {
			setValidHostedEnvironment(t)
			t.Setenv("REGYRE_GATEWAY_SECRET", gatewaySecret)

			_, err := loadServerConfig()
			if err == nil {
				t.Fatal("loadServerConfig() error = nil, want error")
			}
			if strings.Contains(err.Error(), gatewaySecret) {
				t.Fatalf("loadServerConfig() error contains the rejected secret: %v", err)
			}
		})
	}
}

func TestLoadServerConfigRejectsShortOwnerPasswordWithoutLeakingIt(t *testing.T) {
	for _, ownerPassword := range []string{
		strings.Repeat("x", 19),
		"short",
	} {
		t.Run(strconv.Itoa(len(ownerPassword)), func(t *testing.T) {
			setValidHostedEnvironment(t)
			t.Setenv("REGYRE_OWNER_PASSWORD", ownerPassword)

			_, err := loadServerConfig()
			if err == nil {
				t.Fatal("loadServerConfig() error = nil, want error")
			}
			if strings.Contains(err.Error(), ownerPassword) {
				t.Fatalf("loadServerConfig() error contains the rejected password: %v", err)
			}
		})
	}
}

func TestLoadServerConfigRejectsExampleOwnerPasswordWithoutLeakingIt(t *testing.T) {
	const ownerPassword = "replace-with-a-random-password"
	setValidHostedEnvironment(t)
	t.Setenv("REGYRE_OWNER_PASSWORD", ownerPassword)

	_, err := loadServerConfig()
	if err == nil {
		t.Fatal("loadServerConfig() error = nil, want error")
	}
	if strings.Contains(err.Error(), ownerPassword) {
		t.Fatalf("loadServerConfig() error contains the rejected password: %v", err)
	}
}

func TestLoadServerConfigAcceptsTwentyCharacterOwnerPassword(t *testing.T) {
	setValidHostedEnvironment(t)
	t.Setenv("REGYRE_OWNER_PASSWORD", strings.Repeat("x", 20))

	if _, err := loadServerConfig(); err != nil {
		t.Fatalf("loadServerConfig() error = %v", err)
	}
}

func TestLoadServerConfigWithFlagsContainerAndAddrOverride(t *testing.T) {
	clearServerConfigEnvironment(t)
	t.Setenv("REGYRE_ADDR", "0.0.0.0:8080")
	config, err := loadServerConfigWithOptions(true)
	if err != nil {
		t.Fatalf("loadServerConfigWithOptions(true) error = %v", err)
	}
	if config.Addr != "0.0.0.0:8080" {
		t.Fatalf("config.Addr = %q, want 0.0.0.0:8080", config.Addr)
	}

	// --addr must override an invalid REGYRE_ADDR environment value.
	t.Setenv("REGYRE_ADDR", "invalid-host:8080")
	config, err = loadServerConfigWithFlags(false, "[::1]:8090")
	if err != nil {
		t.Fatalf("loadServerConfigWithFlags override error = %v", err)
	}
	if config.Addr != "[::1]:8090" {
		t.Fatalf("config.Addr = %q, want [::1]:8090", config.Addr)
	}
}

func TestRunMigrateDBOverridesDatabaseURL(t *testing.T) {
	clearServerConfigEnvironment(t)
	t.Setenv("DATABASE_URL", "postgres://invalid-user@127.0.0.1:1/never_connected?sslmode=disable")
	dbPath := t.TempDir() + "/cli-override.db"
	if err := run(t.Context(), []string{"migrate", "--db", dbPath}); err != nil {
		t.Fatalf("run(migrate --db) failed when DATABASE_URL is set: %v", err)
	}
}

func TestLoopbackOriginAddr(t *testing.T) {
	tests := []struct {
		in   string
		want string
	}{
		{"0.0.0.0:8080", "127.0.0.1:8080"},
		{"[::]:8080", "[::1]:8080"},
		{"127.0.0.1:9090", "127.0.0.1:9090"},
		{"[::1]:9090", "[::1]:9090"},
	}
	for _, tc := range tests {
		if got := loopbackOriginAddr(tc.in); got != tc.want {
			t.Errorf("loopbackOriginAddr(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}

func TestRunHealthcheck(t *testing.T) {
	t.Run("local ready", func(t *testing.T) {
		clearServerConfigEnvironment(t)
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != "/readyz" {
				t.Errorf("path = %q, want /readyz", r.URL.Path)
			}
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"ready":true}`))
		}))
		defer srv.Close()

		addr := strings.TrimPrefix(srv.URL, "http://")
		if err := run(t.Context(), []string{"healthcheck", "--addr", addr}); err != nil {
			t.Fatalf("healthcheck returned unexpected error: %v", err)
		}
	})

	t.Run("non-200 failure", func(t *testing.T) {
		clearServerConfigEnvironment(t)
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(http.StatusServiceUnavailable)
		}))
		defer srv.Close()

		addr := strings.TrimPrefix(srv.URL, "http://")
		if err := run(t.Context(), []string{"healthcheck", "--addr", addr}); err == nil {
			t.Fatal("expected error for non-200 status")
		}
	})

	t.Run("malformed body failure", func(t *testing.T) {
		clearServerConfigEnvironment(t)
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte("not-json"))
		}))
		defer srv.Close()

		addr := strings.TrimPrefix(srv.URL, "http://")
		if err := run(t.Context(), []string{"healthcheck", "--addr", addr}); err == nil {
			t.Fatal("expected error for malformed JSON body")
		}
	})

	t.Run("hosted headers attached", func(t *testing.T) {
		clearServerConfigEnvironment(t)
		secret := strings.Repeat("ab", 32)
		t.Setenv("REGYRE_MODE", "hosted")
		t.Setenv("REGYRE_ORIGIN_HOST", "origin.example.test")
		t.Setenv("REGYRE_GATEWAY_SECRET", secret)

		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Host != "origin.example.test" {
				t.Errorf("Host = %q, want origin.example.test", r.Host)
			}
			if r.Header.Get("X-Regyre-Gateway-Secret") != secret {
				t.Errorf("missing or wrong gateway secret header")
			}
			if r.Header.Get("X-Regyre-Client") != "owner" {
				t.Errorf("X-Regyre-Client = %q, want owner", r.Header.Get("X-Regyre-Client"))
			}
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"ready":true}`))
		}))
		defer srv.Close()

		addr := strings.TrimPrefix(srv.URL, "http://")
		if err := run(t.Context(), []string{"healthcheck", "--addr", addr}); err != nil {
			t.Fatalf("hosted healthcheck returned unexpected error: %v", err)
		}
	})
}

func TestContainerBindAddrAndMigrateHosted(t *testing.T) {
	tests := []struct {
		in      string
		want    string
		wantErr bool
	}{
		{"127.0.0.1:8080", "0.0.0.0:8080", false},
		{"0.0.0.0:8080", "0.0.0.0:8080", false},
		{"[::1]:8080", "[::]:8080", false},
		{"[::]:9090", "[::]:9090", false},
		{"127.0.0.1:0", "", true},
		{"127.0.0.1:00", "", true},
	}
	for _, tc := range tests {
		got, err := containerBindAddr(tc.in)
		if (err != nil) != tc.wantErr || got != tc.want {
			t.Errorf("containerBindAddr(%q) = (%q, %v), want (%q, err=%v)", tc.in, got, err, tc.want, tc.wantErr)
		}
	}

	clearServerConfigEnvironment(t)
	t.Setenv("REGYRE_MODE", "hosted")
	cfg, err := loadMigrateConfig(false)
	if err != nil || !cfg.Hosted {
		t.Fatalf("loadMigrateConfig(false) in hosted mode = (%+v, %v)", cfg, err)
	}
	if _, err := loadMigrateConfig(true); err == nil {
		t.Fatal("expected error for --container in hosted migrate mode")
	}
}

func TestLoadServerConfigRejectsWhitespaceOwnerPassword(t *testing.T) {
	setValidHostedEnvironment(t)
	ws := strings.Repeat(" ", 20)
	t.Setenv("REGYRE_OWNER_PASSWORD", ws)
	_, err := loadServerConfig()
	if err == nil {
		t.Fatal("expected error for whitespace-only owner password")
	}
	if strings.Contains(err.Error(), ws) {
		t.Fatalf("error leaked password: %v", err)
	}
}

func setValidHostedEnvironment(t *testing.T) {
	t.Helper()
	clearServerConfigEnvironment(t)
	t.Setenv("REGYRE_MODE", "hosted")
	t.Setenv("REGYRE_PUBLIC_ORIGIN", "https://books.example.com")
	t.Setenv("REGYRE_ORIGIN_HOST", "origin.example.com")
	t.Setenv("REGYRE_GATEWAY_SECRET", strings.Repeat("01", 32))
	t.Setenv("REGYRE_OWNER_EMAIL", "owner@example.test")
	t.Setenv("REGYRE_OWNER_PASSWORD", "synthetic-owner-password")
}

func clearServerConfigEnvironment(t *testing.T) {
	t.Helper()
	for _, name := range []string{
		"REGYRE_MODE",
		"REGYRE_ADDR",
		"REGYRE_PUBLIC_ORIGIN",
		"REGYRE_ORIGIN_HOST",
		"REGYRE_GATEWAY_SECRET",
		"REGYRE_OWNER_EMAIL",
		"REGYRE_OWNER_PASSWORD",
	} {
		t.Setenv(name, "")
	}
}
