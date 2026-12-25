package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/xswt442-cmd/regyre/internal/localapp"
)

const (
	PortModeAuto                = string(localapp.PortModeAuto)
	PortModeFixed               = string(localapp.PortModeFixed)
	CloseBehaviorMinimizeToTray = "minimize_to_tray"
	CloseBehaviorQuit           = "quit"
)

var ErrInvalidConfig = errors.New("invalid desktop configuration")

type Config struct {
	Port          int    `json:"port"`
	PortMode      string `json:"portMode"`
	SQLitePath    string `json:"sqlitePath"`
	CloseBehavior string `json:"closeBehavior"`
}

func DefaultConfig() Config {
	return Config{
		Port:          localapp.DefaultPort,
		PortMode:      PortModeAuto,
		SQLitePath:    "",
		CloseBehavior: CloseBehaviorMinimizeToTray,
	}
}

func DefaultConfigPath() (string, error) {
	dir, err := os.UserConfigDir()
	if err != nil {
		return "", fmt.Errorf("locate user config directory: %w", err)
	}
	return filepath.Join(dir, "regyre", "desktop.json"), nil
}

func ValidateConfig(cfg Config) error {
	if cfg.Port < 1 || cfg.Port > 65535 {
		return fmt.Errorf("%w: port %d must be between 1 and 65535", ErrInvalidConfig, cfg.Port)
	}
	if cfg.PortMode != PortModeAuto && cfg.PortMode != PortModeFixed {
		return fmt.Errorf("%w: portMode %q must be %q or %q", ErrInvalidConfig, cfg.PortMode, PortModeAuto, PortModeFixed)
	}
	if cfg.CloseBehavior != CloseBehaviorMinimizeToTray && cfg.CloseBehavior != CloseBehaviorQuit {
		return fmt.Errorf("%w: closeBehavior %q must be %q or %q", ErrInvalidConfig, cfg.CloseBehavior, CloseBehaviorMinimizeToTray, CloseBehaviorQuit)
	}
	if cfg.SQLitePath != "" {
		trimmed := strings.TrimSpace(cfg.SQLitePath)
		if trimmed == "" || strings.ContainsRune(trimmed, 0) {
			return fmt.Errorf("%w: sqlitePath is invalid", ErrInvalidConfig)
		}
		if info, err := os.Stat(trimmed); err == nil && info.IsDir() {
			return fmt.Errorf("%w: sqlitePath %q points to a directory", ErrInvalidConfig, trimmed)
		}
	}
	return nil
}

func LoadConfig(path string) (Config, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return DefaultConfig(), nil
		}
		return Config{}, fmt.Errorf("read %s: %w", path, err)
	}
	var cfg Config
	if err := json.Unmarshal(data, &cfg); err != nil {
		return Config{}, fmt.Errorf("%w: parse %s: %w", ErrInvalidConfig, path, err)
	}
	if err := ValidateConfig(cfg); err != nil {
		return Config{}, err
	}
	return cfg, nil
}

func SaveConfig(path string, cfg Config) error {
	if err := ValidateConfig(cfg); err != nil {
		return err
	}
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return fmt.Errorf("create config directory: %w", err)
	}
	data, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return fmt.Errorf("marshal desktop config: %w", err)
	}
	data = append(data, '\n')

	tmp, err := os.CreateTemp(dir, "desktop.json.*.tmp")
	if err != nil {
		return fmt.Errorf("create temp config file: %w", err)
	}
	tmpName := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpName)
		}
	}()

	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return fmt.Errorf("write temp config file: %w", err)
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return fmt.Errorf("sync temp config file: %w", err)
	}
	if err := tmp.Close(); err != nil {
		return fmt.Errorf("close temp config file: %w", err)
	}
	if err := os.Rename(tmpName, path); err != nil {
		return fmt.Errorf("replace config file: %w", err)
	}
	cleanup = false
	return nil
}

func (c Config) NeedsRuntimeRestart(other Config) bool {
	return c.Port != other.Port ||
		c.PortMode != other.PortMode ||
		strings.TrimSpace(c.SQLitePath) != strings.TrimSpace(other.SQLitePath)
}

func (c Config) LocalAppOptions() localapp.Options {
	return localapp.Options{
		Port:       c.Port,
		PortMode:   localapp.PortMode(c.PortMode),
		SQLitePath: strings.TrimSpace(c.SQLitePath),
	}
}
