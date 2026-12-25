//go:build ignore

package main

import (
	"bytes"
	"encoding/binary"
	"fmt"
	"os"
	"slices"
)

func main() {
	icoData, err := os.ReadFile("../logo/transparent-bg/regyre-favicon.ico")
	if err != nil {
		fatalf("read favicon.ico: %v", err)
	}
	group, images, err := parseICO(icoData)
	if err != nil {
		fatalf("parse favicon.ico: %v", err)
	}

	const (
		rtIcon      uint16 = 3
		rtGroupIcon uint16 = 14
		rtManifest  uint16 = 24
	)

	res := map[uint16]map[uint16][]byte{
		rtIcon:      images,
		rtGroupIcon: {1: group},
		rtManifest:  {1: []byte(windowsManifest)},
	}

	syso, err := buildCOFF(res)
	if err != nil {
		fatalf("build COFF: %v", err)
	}
	if err := os.WriteFile("rsrc_windows_amd64.syso", syso, 0o644); err != nil {
		fatalf("write rsrc_windows_amd64.syso: %v", err)
	}
	fmt.Printf("generated rsrc_windows_amd64.syso (%d bytes, %d icons)\n", len(syso), len(images))
}

func fatalf(format string, args ...any) {
	fmt.Fprintf(os.Stderr, format+"\n", args...)
	os.Exit(1)
}

const windowsManifest = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0">
  <assemblyIdentity type="win32" name="com.github.xswt442.regyre.desktop" version="0.0.4.0" processorArchitecture="*"/>
  <dependency>
    <dependentAssembly>
      <assemblyIdentity type="win32" name="Microsoft.Windows.Common-Controls" version="6.0.0.0" processorArchitecture="*" publicKeyToken="6595b64144ccf1df" language="*"/>
    </dependentAssembly>
  </dependency>
  <compatibility xmlns="urn:schemas-microsoft-com:compatibility.v1">
    <application>
      <supportedOS Id="{8e0f7a12-bfb3-4fe8-b9a5-48fd50a15a9a}"/>
    </application>
  </compatibility>
  <application xmlns="urn:schemas-microsoft-com:asm.v3">
    <windowsSettings>
      <dpiAware xmlns="http://schemas.microsoft.com/SMI/2005/WindowsSettings">true/pm</dpiAware>
      <dpiAwareness xmlns="http://schemas.microsoft.com/SMI/2016/WindowsSettings">PerMonitorV2</dpiAwareness>
      <activeCodePage xmlns="http://schemas.microsoft.com/SMI/2019/WindowsSettings">UTF-8</activeCodePage>
    </windowsSettings>
  </application>
</assembly>
`

func parseICO(data []byte) (group []byte, images map[uint16][]byte, err error) {
	if len(data) < 6 {
		return nil, nil, fmt.Errorf("ICO too short: %d bytes", len(data))
	}
	le := binary.LittleEndian
	reserved := le.Uint16(data[0:2])
	typ := le.Uint16(data[2:4])
	count := int(le.Uint16(data[4:6]))
	if reserved != 0 || typ != 1 || count == 0 {
		return nil, nil, fmt.Errorf("invalid ICO header (reserved=%d type=%d count=%d)", reserved, typ, count)
	}
	if len(data) < 6+16*count {
		return nil, nil, fmt.Errorf("ICO directory truncated")
	}

	images = make(map[uint16][]byte, count)
	var grp bytes.Buffer
	_ = binary.Write(&grp, le, [3]uint16{0, 1, uint16(count)})

	for i := 0; i < count; i++ {
		entry := data[6+16*i : 6+16*(i+1)]
		size := int(le.Uint32(entry[8:12]))
		offset := int(le.Uint32(entry[12:16]))
		if offset < 0 || size <= 0 || offset+size > len(data) {
			return nil, nil, fmt.Errorf("ICO image %d out of bounds (offset=%d size=%d len=%d)", i, offset, size, len(data))
		}
		id := uint16(i + 1)
		images[id] = data[offset : offset+size]
		grp.Write(entry[0:12])
		_ = binary.Write(&grp, le, id)
	}
	return grp.Bytes(), images, nil
}

func buildCOFF(res map[uint16]map[uint16][]byte) ([]byte, error) {
	const (
		amd64Machine       uint16 = 0x8664
		relocAMD64Addr32NB uint16 = 0x0003
		langID             uint32 = 0x0409
	)

	types := sortedKeys(res)
	dirSize := func(n int) int { return 16 + 8*n }
	size := dirSize(len(types))
	count := 0
	for _, t := range types {
		size += dirSize(len(res[t])) + len(res[t])*dirSize(1)
		count += len(res[t])
	}
	entriesAt := size
	dataAt := entriesAt + 16*count

	raw := make([]byte, dataAt)
	le := binary.LittleEndian
	setIDCount := func(at, n int) {
		le.PutUint16(raw[at+14:], uint16(n))
	}

	var relocs []uint32
	var data bytes.Buffer
	setIDCount(0, len(types))
	next := dirSize(len(types))
	entry := entriesAt

	for i, t := range types {
		le.PutUint32(raw[16+8*i:], uint32(t))
		le.PutUint32(raw[16+8*i+4:], uint32(next)|0x80000000)

		ids := sortedKeys(res[t])
		idDir := next
		setIDCount(idDir, len(ids))
		next += dirSize(len(ids))

		for j, id := range ids {
			le.PutUint32(raw[idDir+16+8*j:], uint32(id))
			le.PutUint32(raw[idDir+16+8*j+4:], uint32(next)|0x80000000)

			setIDCount(next, 1)
			le.PutUint32(raw[next+16:], langID)
			le.PutUint32(raw[next+20:], uint32(entry))
			next += dirSize(1)

			for data.Len()%8 != 0 {
				data.WriteByte(0)
			}
			payload := res[t][id]
			le.PutUint32(raw[entry:], uint32(dataAt+data.Len()))
			le.PutUint32(raw[entry+4:], uint32(len(payload)))
			relocs = append(relocs, uint32(entry))
			entry += 16
			data.Write(payload)
		}
	}

	raw = append(raw, data.Bytes()...)
	for len(raw)%4 != 0 {
		raw = append(raw, 0)
	}

	var out bytes.Buffer
	const headerSize, sectionHeaderSize = 20, 40
	rawAt := headerSize + sectionHeaderSize
	relocAt := rawAt + len(raw)
	symbolsAt := relocAt + 10*len(relocs)

	_ = binary.Write(&out, le, struct {
		Machine, Sections                   uint16
		Time, Symbols, SymbolCount          uint32
		OptionalHeaderSize, Characteristics uint16
	}{amd64Machine, 1, 0, uint32(symbolsAt), 1, 0, 0})

	_ = binary.Write(&out, le, struct {
		Name                                        [8]byte
		VirtualSize, VirtualAddress, RawSize, RawAt uint32
		RelocAt, LineNumbersAt                      uint32
		Relocs, LineNumbers                         uint16
		Characteristics                             uint32
	}{[8]byte{'.', 'r', 's', 'r', 'c'}, 0, 0, uint32(len(raw)), uint32(rawAt), uint32(relocAt), 0, uint16(len(relocs)), 0, 0x40000040})

	out.Write(raw)
	for _, r := range relocs {
		_ = binary.Write(&out, le, r)
		_ = binary.Write(&out, le, uint32(0))
		_ = binary.Write(&out, le, relocAMD64Addr32NB)
	}

	// Single static section symbol + empty string table.
	out.Write([]byte{'.', 'r', 's', 'r', 'c', 0, 0, 0})
	_ = binary.Write(&out, le, uint32(0))
	_ = binary.Write(&out, le, uint16(1))
	_ = binary.Write(&out, le, uint16(0))
	out.Write([]byte{3, 0})
	_ = binary.Write(&out, le, uint32(4))
	return out.Bytes(), nil
}

func sortedKeys[V any](m map[uint16]V) []uint16 {
	keys := make([]uint16, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	slices.Sort(keys)
	return keys
}
