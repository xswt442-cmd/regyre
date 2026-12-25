package main

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"path/filepath"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
	"github.com/xswt442-cmd/regyre/internal/localapp"
)

func reserveFreePort(t *testing.T) int {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen free port: %v", err)
	}
	port := ln.Addr().(*net.TCPAddr).Port
	_ = ln.Close()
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
		t.Fatalf("decode /readyz: %v", err)
	}
	if !payload.Ready {
		t.Fatalf("/readyz reported ready=false")
	}
}

func TestSettingsViewRenderAndValidation(t *testing.T) {
	var saved *Config
	initial := DefaultConfig()
	view := buildSettingsView(initial, SettingsCallbacks{
		DefaultSQLitePath: "/default/regyre.db",
		OnSave: func(next Config, done func(error)) {
			c := next
			saved = &c
			done(nil)
		},
	})

	tt := ui.NewTester(view, 520, 480)
	if !tt.HasText("监听端口与冲突策略") || !tt.HasText("SQLite 数据库路径") || !tt.HasText("关闭主窗口时") {
		t.Fatalf("missing expected section headers in %q", tt.Texts())
	}
	if !tt.HasText("/default/regyre.db") {
		t.Fatalf("expected default sqlite path in %q", tt.Texts())
	}

	// Invalid port prevents save.
	if err := tt.Focus("监听端口号"); err != nil {
		t.Fatalf("Focus port: %v", err)
	}
	tt.Key(ui.Ctrl, ui.KeyA)
	tt.Type("99999")
	if err := tt.Click("保存"); err != nil {
		t.Fatalf("Click 保存: %v", err)
	}
	if saved != nil {
		t.Fatalf("OnSave should not be called on invalid port, got %+v", *saved)
	}
	if !tt.HasText("1–65535") {
		t.Fatalf("expected port validation error in %q", tt.Texts())
	}

	// Valid port + change close behavior calls OnSave.
	if err := tt.Focus("监听端口号"); err != nil {
		t.Fatalf("Focus port: %v", err)
	}
	tt.Key(ui.Ctrl, ui.KeyA)
	tt.Type("8090")
	if err := tt.Click("直接退出程序"); err != nil {
		t.Fatalf("Click 直接退出程序: %v", err)
	}
	if err := tt.Click("保存"); err != nil {
		t.Fatalf("Click 保存: %v", err)
	}
	if saved == nil {
		t.Fatalf("expected OnSave to be called")
	}
	if saved.Port != 8090 || saved.CloseBehavior != CloseBehaviorQuit {
		t.Fatalf("saved = %+v, want Port=8090 CloseBehavior=quit", *saved)
	}
	if u := tt.Untracked(); len(u) > 0 {
		t.Errorf("untracked signal reads: %v", u)
	}
}

func TestSettingsViewCustomSQLiteValidation(t *testing.T) {
	var saved *Config
	view := buildSettingsView(DefaultConfig(), SettingsCallbacks{
		DefaultSQLitePath: "/default/regyre.db",
		BrowseOpen: func(onPicked func(string)) {
			onPicked("/tmp/custom.db")
		},
		OnSave: func(next Config, done func(error)) {
			c := next
			saved = &c
			done(nil)
		},
	})

	tt := ui.NewTester(view, 520, 480)
	if err := tt.Click("自定义文件"); err != nil {
		t.Fatalf("Click 自定义文件: %v", err)
	}
	if err := tt.Click("保存"); err != nil {
		t.Fatalf("Click 保存: %v", err)
	}
	if saved != nil {
		t.Fatalf("expected empty custom path to be rejected, got %+v", *saved)
	}
	if !tt.HasText("SQLite") {
		t.Fatalf("expected error message in %q", tt.Texts())
	}

	if err := tt.Click("选择已有…"); err != nil {
		t.Fatalf("Click 选择已有…: %v", err)
	}
	if err := tt.Click("保存"); err != nil {
		t.Fatalf("Click 保存: %v", err)
	}
	if saved == nil || saved.SQLitePath != "/tmp/custom.db" {
		t.Fatalf("saved = %+v, want SQLitePath=/tmp/custom.db", saved)
	}
	if u := tt.Untracked(); len(u) > 0 {
		t.Errorf("untracked signal reads: %v", u)
	}
}

func TestApplyRuntimeConfigHotRestartAndRollback(t *testing.T) {
	dir := t.TempDir()
	cfgPath := filepath.Join(dir, "desktop.json")
	portA := reserveFreePort(t)
	portB := reserveFreePort(t)
	for portB == portA {
		portB = reserveFreePort(t)
	}
	dbA := filepath.Join(dir, "a.db")
	dbB := filepath.Join(dir, "b.db")

	prev := Config{
		Port:          portA,
		PortMode:      PortModeFixed,
		SQLitePath:    dbA,
		CloseBehavior: CloseBehaviorMinimizeToTray,
	}
	rt, err := localapp.Start(context.Background(), prev.LocalAppOptions())
	if err != nil {
		t.Fatalf("initial Start: %v", err)
	}
	defer func() {
		if rt != nil {
			closeCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			_ = rt.Close(closeCtx)
		}
	}()
	assertReady(t, rt.Origin)

	// 1. Changing only CloseBehavior saves without restart.
	closeOnly := prev
	closeOnly.CloseBehavior = CloseBehaviorQuit
	nextRT, restarted, err := applyRuntimeConfig(context.Background(), cfgPath, prev, rt, closeOnly)
	if err != nil || restarted || nextRT != rt {
		t.Fatalf("closeOnly = (%v, %v, %v), want same runtime, restarted=false, err=nil", nextRT, restarted, err)
	}
	prev = closeOnly

	// 2. Switching to occupied fixed port fails and keeps old runtime + config.
	blocker, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen blocker: %v", err)
	}
	defer blocker.Close()
	occupiedPort := blocker.Addr().(*net.TCPAddr).Port

	conflictCfg := prev
	conflictCfg.Port = occupiedPort
	conflictCfg.PortMode = PortModeFixed
	nextRT, restarted, err = applyRuntimeConfig(context.Background(), cfgPath, prev, rt, conflictCfg)
	if err == nil || !errors.Is(err, localapp.ErrPortInUse) {
		t.Fatalf("conflict error = %v, want ErrPortInUse", err)
	}
	if restarted || nextRT != rt {
		t.Fatalf("expected original runtime to remain active on conflict")
	}
	assertReady(t, rt.Origin)
	persisted, err := LoadConfig(cfgPath)
	if err != nil || persisted.Port != portA {
		t.Fatalf("persisted config after failed restart = (%+v, %v), want Port=%d", persisted, err, portA)
	}

	// 3. Switching to free port B + dbB restarts cleanly and releases port A.
	targetCfg := Config{
		Port:          portB,
		PortMode:      PortModeFixed,
		SQLitePath:    dbB,
		CloseBehavior: CloseBehaviorQuit,
	}
	nextRT, restarted, err = applyRuntimeConfig(context.Background(), cfgPath, prev, rt, targetCfg)
	if err != nil || !restarted || nextRT == nil || nextRT.Port != portB {
		t.Fatalf("hot restart = (%v, %v, %v), want port %d", nextRT, restarted, err, portB)
	}
	rt = nextRT
	assertReady(t, rt.Origin)
	persisted, err = LoadConfig(cfgPath)
	if err != nil || persisted.Port != portB || persisted.SQLitePath != dbB {
		t.Fatalf("persisted config after restart = (%+v, %v), want %+v", persisted, err, targetCfg)
	}
}
