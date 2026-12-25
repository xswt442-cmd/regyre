package main

import (
	"bytes"
	"encoding/binary"
	"os"
	"testing"

	"github.com/xswt442-cmd/regyre/logo"
)

func TestParseArgsVersion(t *testing.T) {
	show, err := parseArgs([]string{"--version"})
	if err != nil {
		t.Fatalf("parseArgs(--version) error = %v", err)
	}
	if !show {
		t.Fatalf("parseArgs(--version) show = false, want true")
	}

	show, err = parseArgs(nil)
	if err != nil {
		t.Fatalf("parseArgs(nil) error = %v", err)
	}
	if show {
		t.Fatalf("parseArgs(nil) show = true, want false")
	}
}

func TestEmbeddedIconsNonEmpty(t *testing.T) {
	pngMagic := []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'}
	for name, data := range map[string][]byte{
		"AppIconPNG":  logo.AppIconPNG,
		"TrayIconPNG": logo.TrayIconPNG,
	} {
		if len(data) == 0 {
			t.Fatalf("%s is empty", name)
		}
		if !bytes.HasPrefix(data, pngMagic) {
			t.Fatalf("%s does not start with PNG magic bytes", name)
		}
	}
}

func TestWindowsSysoValidCOFF(t *testing.T) {
	data, err := os.ReadFile("rsrc_windows_amd64.syso")
	if err != nil {
		t.Fatalf("read rsrc_windows_amd64.syso: %v", err)
	}
	if len(data) < 60 {
		t.Fatalf("rsrc_windows_amd64.syso too short: %d bytes", len(data))
	}
	machine := binary.LittleEndian.Uint16(data[0:2])
	if machine != 0x8664 {
		t.Fatalf("COFF machine = 0x%04x, want 0x8664 (amd64)", machine)
	}
	sectionName := string(bytes.TrimRight(data[20:28], "\x00"))
	if sectionName != ".rsrc" {
		t.Fatalf("COFF section name = %q, want .rsrc", sectionName)
	}
}
