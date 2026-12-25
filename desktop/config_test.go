package main

import (
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func TestLoadConfigMissingReturnsDefault(t *testing.T) {
	path := filepath.Join(t.TempDir(), "missing", "desktop.json")
	cfg, err := LoadConfig(path)
	if err != nil {
		t.Fatalf("LoadConfig(missing) error = %v", err)
	}
	if !reflect.DeepEqual(cfg, DefaultConfig()) {
		t.Fatalf("LoadConfig(missing) = %+v, want %+v", cfg, DefaultConfig())
	}
}

func TestSaveAndLoadConfigAtomicRoundTrip(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "desktop.json")
	want := Config{
		Port:          9091,
		PortMode:      PortModeFixed,
		SQLitePath:    filepath.Join(dir, "custom.db"),
		CloseBehavior: CloseBehaviorQuit,
	}

	if err := SaveConfig(path, want); err != nil {
		t.Fatalf("SaveConfig() error = %v", err)
	}

	got, err := LoadConfig(path)
	if err != nil {
		t.Fatalf("LoadConfig() error = %v", err)
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("LoadConfig() = %+v, want %+v", got, want)
	}

	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatalf("ReadDir() error = %v", err)
	}
	for _, entry := range entries {
		if strings.HasSuffix(entry.Name(), ".tmp") {
			t.Fatalf("leftover temp file found: %s", entry.Name())
		}
	}
}

func TestLoadConfigCorruptedJSONPreservesFile(t *testing.T) {
	path := filepath.Join(t.TempDir(), "desktop.json")
	raw := "{not valid json"
	if err := os.WriteFile(path, []byte(raw), 0o644); err != nil {
		t.Fatalf("WriteFile() error = %v", err)
	}

	_, err := LoadConfig(path)
	if !errors.Is(err, ErrInvalidConfig) {
		t.Fatalf("LoadConfig() error = %v, want errors.Is(_, ErrInvalidConfig)", err)
	}

	after, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("ReadFile() error = %v", err)
	}
	if string(after) != raw {
		t.Fatalf("corrupted file was modified: got %q, want %q", string(after), raw)
	}
}

func TestValidateConfigRejectsInvalidValues(t *testing.T) {
	dir := t.TempDir()
	tests := []struct {
		name string
		cfg  Config
	}{
		{name: "port zero", cfg: Config{Port: 0, PortMode: PortModeAuto, CloseBehavior: CloseBehaviorQuit}},
		{name: "port negative", cfg: Config{Port: -1, PortMode: PortModeAuto, CloseBehavior: CloseBehaviorQuit}},
		{name: "port too large", cfg: Config{Port: 65536, PortMode: PortModeAuto, CloseBehavior: CloseBehaviorQuit}},
		{name: "invalid port mode", cfg: Config{Port: 8080, PortMode: "random", CloseBehavior: CloseBehaviorQuit}},
		{name: "invalid close behavior", cfg: Config{Port: 8080, PortMode: PortModeAuto, CloseBehavior: "hide"}},
		{name: "whitespace sqlite path", cfg: Config{Port: 8080, PortMode: PortModeAuto, SQLitePath: "   ", CloseBehavior: CloseBehaviorQuit}},
		{name: "sqlite path is directory", cfg: Config{Port: 8080, PortMode: PortModeAuto, SQLitePath: dir, CloseBehavior: CloseBehaviorQuit}},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			err := ValidateConfig(tc.cfg)
			if !errors.Is(err, ErrInvalidConfig) {
				t.Fatalf("ValidateConfig(%+v) error = %v, want ErrInvalidConfig", tc.cfg, err)
			}
		})
	}
}

func TestConfigNeedsRuntimeRestart(t *testing.T) {
	base := DefaultConfig()

	closeOnly := base
	closeOnly.CloseBehavior = CloseBehaviorQuit
	if base.NeedsRuntimeRestart(closeOnly) {
		t.Fatalf("expected changing only CloseBehavior not to require restart")
	}

	portChanged := base
	portChanged.Port = 8090
	if !base.NeedsRuntimeRestart(portChanged) {
		t.Fatalf("expected changing Port to require restart")
	}

	modeChanged := base
	modeChanged.PortMode = PortModeFixed
	if !base.NeedsRuntimeRestart(modeChanged) {
		t.Fatalf("expected changing PortMode to require restart")
	}

	dbChanged := base
	dbChanged.SQLitePath = "/tmp/other.db"
	if !base.NeedsRuntimeRestart(dbChanged) {
		t.Fatalf("expected changing SQLitePath to require restart")
	}
}
