package localapp

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func reserveFreePort(t *testing.T) int {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen free port: %v", err)
	}
	port := ln.Addr().(*net.TCPAddr).Port
	if err := ln.Close(); err != nil {
		t.Fatalf("close temp listener: %v", err)
	}
	return port
}

func assertReady(t *testing.T, origin string) {
	t.Helper()
	client := &http.Client{Timeout: 3 * time.Second}
	resp, err := client.Get(origin + "/readyz")
	if err != nil {
		t.Fatalf("GET %s/readyz error = %v", origin, err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("GET %s/readyz status = %d, want 200", origin, resp.StatusCode)
	}
	var payload struct {
		Ready bool `json:"ready"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&payload); err != nil {
		t.Fatalf("decode /readyz JSON: %v", err)
	}
	if !payload.Ready {
		t.Fatalf("/readyz reported ready=false")
	}
}

func TestStartReadyAndClose(t *testing.T) {
	port := reserveFreePort(t)
	dbPath := filepath.Join(t.TempDir(), "ready.db")

	rt, err := Start(context.Background(), Options{
		Port:       port,
		PortMode:   PortModeAuto,
		SQLitePath: dbPath,
	})
	if err != nil {
		t.Fatalf("Start() error = %v", err)
	}
	if rt.Port != port {
		t.Fatalf("rt.Port = %d, want %d", rt.Port, port)
	}
	if rt.PortFallback {
		t.Fatalf("rt.PortFallback = true, want false")
	}
	wantOrigin := fmt.Sprintf("http://127.0.0.1:%d", port)
	if rt.Origin != wantOrigin {
		t.Fatalf("rt.Origin = %q, want %q", rt.Origin, wantOrigin)
	}
	if rt.MCPURL != wantOrigin+"/mcp" {
		t.Fatalf("rt.MCPURL = %q, want %q", rt.MCPURL, wantOrigin+"/mcp")
	}
	if rt.SQLitePath != dbPath {
		t.Fatalf("rt.SQLitePath = %q, want %q", rt.SQLitePath, dbPath)
	}

	assertReady(t, rt.Origin)

	closeCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := rt.Close(closeCtx); err != nil {
		t.Fatalf("Close() error = %v", err)
	}

	// Verify port is released.
	ln, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", port))
	if err != nil {
		t.Fatalf("re-bind port %d after Close(): %v", port, err)
	}
	_ = ln.Close()

	// Verify SQLite file is released and removable.
	if err := os.Remove(dbPath); err != nil {
		t.Fatalf("remove sqlite file after Close(): %v", err)
	}
}

func TestStartPortModeAutoFallback(t *testing.T) {
	blocker, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen blocker: %v", err)
	}
	defer blocker.Close()
	occupiedPort := blocker.Addr().(*net.TCPAddr).Port

	dbPath := filepath.Join(t.TempDir(), "fallback.db")
	rt, err := Start(context.Background(), Options{
		Port:       occupiedPort,
		PortMode:   PortModeAuto,
		SQLitePath: dbPath,
	})
	if err != nil {
		t.Fatalf("Start() with PortModeAuto error = %v", err)
	}
	defer func() {
		closeCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = rt.Close(closeCtx)
	}()

	if !rt.PortFallback {
		t.Fatalf("rt.PortFallback = false, want true")
	}
	if rt.Port == occupiedPort {
		t.Fatalf("rt.Port = %d, expected fallback port != occupiedPort", rt.Port)
	}
	wantOrigin := fmt.Sprintf("http://127.0.0.1:%d", rt.Port)
	if rt.Origin != wantOrigin {
		t.Fatalf("rt.Origin = %q, want %q", rt.Origin, wantOrigin)
	}
	if rt.MCPURL != wantOrigin+"/mcp" {
		t.Fatalf("rt.MCPURL = %q, want %q", rt.MCPURL, wantOrigin+"/mcp")
	}

	assertReady(t, rt.Origin)
}

func TestStartPortModeFixedReturnsErrPortInUse(t *testing.T) {
	blocker, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen blocker: %v", err)
	}
	defer blocker.Close()
	occupiedPort := blocker.Addr().(*net.TCPAddr).Port

	dbPath := filepath.Join(t.TempDir(), "should-not-exist.db")
	rt, err := Start(context.Background(), Options{
		Port:       occupiedPort,
		PortMode:   PortModeFixed,
		SQLitePath: dbPath,
	})
	if rt != nil {
		_ = rt.Close(context.Background())
		t.Fatalf("Start() returned non-nil runtime on port conflict")
	}
	if !errors.Is(err, ErrPortInUse) {
		t.Fatalf("Start() error = %v, want errors.Is(_, ErrPortInUse)", err)
	}
	if _, statErr := os.Stat(dbPath); !errors.Is(statErr, os.ErrNotExist) {
		t.Fatalf("expected sqlite file %q not to be created on bind conflict, stat err = %v", dbPath, statErr)
	}
}

func TestStartCloseSequentialRestart(t *testing.T) {
	dir := t.TempDir()
	portA := reserveFreePort(t)
	portB := reserveFreePort(t)
	for portB == portA {
		portB = reserveFreePort(t)
	}
	dbA := filepath.Join(dir, "a.db")
	dbB := filepath.Join(dir, "b.db")

	steps := []struct {
		port int
		db   string
	}{
		{portA, dbA},
		{portB, dbB},
		{portA, dbA},
	}

	for i, step := range steps {
		rt, err := Start(context.Background(), Options{
			Port:       step.port,
			PortMode:   PortModeFixed,
			SQLitePath: step.db,
		})
		if err != nil {
			t.Fatalf("step %d Start(port=%d, db=%s) error = %v", i, step.port, step.db, err)
		}
		assertReady(t, rt.Origin)

		closeCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		err = rt.Close(closeCtx)
		cancel()
		if err != nil {
			t.Fatalf("step %d Close() error = %v", i, err)
		}
	}
}

func TestStartValidationErrors(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "invalid.db")
	tests := []struct {
		name string
		opts Options
	}{
		{name: "port zero", opts: Options{Port: 0, SQLitePath: dbPath}},
		{name: "port negative", opts: Options{Port: -1, SQLitePath: dbPath}},
		{name: "port 65536", opts: Options{Port: 65536, SQLitePath: dbPath}},
		{name: "port 70000", opts: Options{Port: 70000, SQLitePath: dbPath}},
		{name: "invalid port mode", opts: Options{Port: 8080, PortMode: "invalid", SQLitePath: dbPath}},
		{name: "negative max open conns", opts: Options{Port: 8080, MaxOpenConns: -1, SQLitePath: dbPath}},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			rt, err := Start(context.Background(), tc.opts)
			if rt != nil {
				_ = rt.Close(context.Background())
			}
			if err == nil {
				t.Fatalf("Start(%+v) error = nil, want error", tc.opts)
			}
		})
	}
}
