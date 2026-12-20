package main

import (
	"errors"
	"net"
	"net/url"
	"os"
	"strconv"
	"strings"
	"unicode/utf8"
)

const (
	defaultServerAddr    = "127.0.0.1:8080"
	exampleOwnerPassword = "replace-with-a-random-password"
)

type serverConfig struct {
	Addr          string
	Hosted        bool
	PublicOrigin  string
	OriginHost    string
	GatewaySecret string
	OwnerEmail    string
	OwnerPassword string
}

func loadServerConfig() (serverConfig, error) {
	return loadServerConfigWithOptions(false)
}

func loadServerConfigWithOptions(container bool) (serverConfig, error) {
	return loadServerConfigWithFlags(container, "")
}

func loopbackOriginAddr(addr string) string {
	host, port, err := net.SplitHostPort(addr)
	if err != nil {
		return addr
	}
	ip := net.ParseIP(host)
	if ip != nil && ip.IsUnspecified() {
		if ip.To4() == nil {
			return net.JoinHostPort("::1", port)
		}
		return net.JoinHostPort("127.0.0.1", port)
	}
	return addr
}

func loadMigrateConfig(container bool) (serverConfig, error) {
	mode := os.Getenv("REGYRE_MODE")
	if mode != "" && mode != "local" && mode != "hosted" {
		return serverConfig{}, errors.New("REGYRE_MODE must be local or hosted")
	}
	if container && mode == "hosted" {
		return serverConfig{}, errors.New("--container cannot be used in hosted mode")
	}
	return serverConfig{Hosted: mode == "hosted"}, nil
}

func containerBindAddr(addr string) (string, error) {
	host, port, err := net.SplitHostPort(addr)
	if err != nil {
		return "", errors.New("--container requires a fixed port")
	}
	portNum, err := strconv.ParseUint(port, 10, 16)
	if err != nil || portNum == 0 {
		return "", errors.New("--container requires a fixed port")
	}
	ip := net.ParseIP(host)
	bindHost := "0.0.0.0"
	if ip != nil && ip.To4() == nil {
		bindHost = "::"
	}
	return net.JoinHostPort(bindHost, strconv.FormatUint(portNum, 10)), nil
}

func loadServerConfigWithFlags(container bool, addrOverride string) (serverConfig, error) {
	mode := os.Getenv("REGYRE_MODE")
	if mode != "" && mode != "local" && mode != "hosted" {
		return serverConfig{}, errors.New("REGYRE_MODE must be local or hosted")
	}
	if container && mode == "hosted" {
		return serverConfig{}, errors.New("--container cannot be used in hosted mode")
	}

	addr := strings.TrimSpace(addrOverride)
	if addr == "" {
		addr = os.Getenv("REGYRE_ADDR")
	}
	if addr == "" {
		if container {
			addr = "0.0.0.0:8080"
		} else {
			addr = defaultServerAddr
		}
	}
	if err := validateServerAddrForMode(addr, container); err != nil {
		return serverConfig{}, err
	}

	config := serverConfig{Addr: addr}
	if mode != "hosted" {
		return config, nil
	}
	config.Hosted = true

	publicOrigin := os.Getenv("REGYRE_PUBLIC_ORIGIN")
	if publicOrigin == "" {
		return serverConfig{}, errors.New("REGYRE_PUBLIC_ORIGIN is required in hosted mode")
	}
	canonicalOrigin, publicHost, err := parsePublicOrigin(publicOrigin)
	if err != nil {
		return serverConfig{}, err
	}
	config.PublicOrigin = canonicalOrigin

	originHost := os.Getenv("REGYRE_ORIGIN_HOST")
	if originHost == "" {
		return serverConfig{}, errors.New("REGYRE_ORIGIN_HOST is required in hosted mode")
	}
	canonicalOriginHost, ok := canonicalDNSHostname(originHost)
	if !ok {
		return serverConfig{}, errors.New("REGYRE_ORIGIN_HOST must be a DNS hostname without a port or path")
	}
	if canonicalOriginHost == publicHost {
		return serverConfig{}, errors.New("REGYRE_ORIGIN_HOST must differ from the public origin hostname")
	}
	config.OriginHost = canonicalOriginHost

	gatewaySecret := os.Getenv("REGYRE_GATEWAY_SECRET")
	if gatewaySecret == "" {
		return serverConfig{}, errors.New("REGYRE_GATEWAY_SECRET is required in hosted mode")
	}
	if !isLowercaseHex(gatewaySecret, 32) {
		return serverConfig{}, errors.New("REGYRE_GATEWAY_SECRET must be exactly 64 lowercase hexadecimal characters")
	}
	config.GatewaySecret = gatewaySecret

	ownerEmail := strings.TrimSpace(os.Getenv("REGYRE_OWNER_EMAIL"))
	if ownerEmail == "" {
		return serverConfig{}, errors.New("REGYRE_OWNER_EMAIL is required in hosted mode")
	}
	config.OwnerEmail = ownerEmail

	ownerPassword := os.Getenv("REGYRE_OWNER_PASSWORD")
	if ownerPassword == exampleOwnerPassword {
		return serverConfig{}, errors.New("REGYRE_OWNER_PASSWORD must not use the example value in hosted mode")
	}
	if strings.TrimSpace(ownerPassword) == "" {
		return serverConfig{}, errors.New("REGYRE_OWNER_PASSWORD is required in hosted mode")
	}
	if utf8.RuneCountInString(ownerPassword) < 20 {
		return serverConfig{}, errors.New("REGYRE_OWNER_PASSWORD must be at least 20 characters in hosted mode")
	}
	config.OwnerPassword = ownerPassword

	return config, nil
}

func validateServerAddr(addr string) error {
	return validateServerAddrForMode(addr, false)
}

func validateServerAddrForMode(addr string, container bool) error {
	invalidErr := func() error {
		if container {
			return errors.New("REGYRE_ADDR must use a loopback or unspecified IP (e.g. 127.0.0.1:8080, [::1]:8080, or 0.0.0.0:8080)")
		}
		return errors.New("REGYRE_ADDR must use a loopback IP (127.0.0.1 or [::1]) and numeric port")
	}
	host, port, err := net.SplitHostPort(addr)
	if err != nil {
		return invalidErr()
	}
	ip := net.ParseIP(host)
	if ip == nil || (!ip.IsLoopback() && (!container || !ip.IsUnspecified())) {
		return invalidErr()
	}
	if !isDecimal(port) {
		return invalidErr()
	}
	if _, err := strconv.ParseUint(port, 10, 16); err != nil {
		return invalidErr()
	}
	return nil
}

func parsePublicOrigin(raw string) (string, string, error) {
	if strings.ContainsAny(raw, "?#") {
		return "", "", errors.New("REGYRE_PUBLIC_ORIGIN must not contain a query or fragment")
	}

	parsed, err := url.Parse(raw)
	if err != nil {
		return "", "", errors.New("REGYRE_PUBLIC_ORIGIN must be a valid HTTPS origin")
	}
	if !strings.EqualFold(parsed.Scheme, "https") {
		return "", "", errors.New("REGYRE_PUBLIC_ORIGIN must use HTTPS")
	}
	if parsed.User != nil {
		return "", "", errors.New("REGYRE_PUBLIC_ORIGIN must not contain credentials")
	}
	if parsed.Opaque != "" || parsed.Host == "" {
		return "", "", errors.New("REGYRE_PUBLIC_ORIGIN must contain a DNS hostname")
	}
	if parsed.Path != "" && parsed.Path != "/" {
		return "", "", errors.New("REGYRE_PUBLIC_ORIGIN must not contain a path")
	}
	if parsed.RawQuery != "" || parsed.ForceQuery || parsed.Fragment != "" || parsed.RawFragment != "" {
		return "", "", errors.New("REGYRE_PUBLIC_ORIGIN must not contain a query or fragment")
	}

	hostPart, portPart, ok := splitURLHost(parsed.Host)
	if !ok {
		return "", "", errors.New("REGYRE_PUBLIC_ORIGIN must contain a DNS hostname")
	}
	hostname, ok := canonicalDNSHostname(hostPart)
	if !ok || !strings.Contains(hostname, ".") {
		return "", "", errors.New("REGYRE_PUBLIC_ORIGIN must contain a public DNS hostname")
	}

	canonicalPort := ""
	if portPart != "" {
		if !isDecimal(portPart) {
			return "", "", errors.New("REGYRE_PUBLIC_ORIGIN port must be numeric")
		}
		port, err := strconv.ParseUint(portPart, 10, 16)
		if err != nil || port == 0 || port == 443 {
			return "", "", errors.New("REGYRE_PUBLIC_ORIGIN port must be a valid non-default HTTPS port")
		}
		canonicalPort = ":" + strconv.FormatUint(port, 10)
	}

	return "https://" + hostname + canonicalPort, hostname, nil
}

func splitURLHost(authority string) (string, string, bool) {
	if authority == "" || strings.ContainsAny(authority, "[]") || strings.Count(authority, ":") > 1 {
		return "", "", false
	}
	host, port, hasPort := strings.Cut(authority, ":")
	if host == "" || (hasPort && port == "") {
		return "", "", false
	}
	return host, port, true
}

func canonicalDNSHostname(raw string) (string, bool) {
	if raw == "" || len(raw) > 253 || strings.HasSuffix(raw, ".") {
		return "", false
	}
	hostname := strings.ToLower(raw)
	if net.ParseIP(hostname) != nil {
		return "", false
	}
	for _, label := range strings.Split(hostname, ".") {
		if len(label) == 0 || len(label) > 63 || label[0] == '-' || label[len(label)-1] == '-' {
			return "", false
		}
		for index := 0; index < len(label); index++ {
			character := label[index]
			if (character < 'a' || character > 'z') &&
				(character < '0' || character > '9') &&
				character != '-' {
				return "", false
			}
		}
	}
	return hostname, true
}

func isDecimal(value string) bool {
	if value == "" {
		return false
	}
	for index := 0; index < len(value); index++ {
		if value[index] < '0' || value[index] > '9' {
			return false
		}
	}
	return true
}

func isLowercaseHex(value string, byteLength int) bool {
	if len(value) != byteLength*2 {
		return false
	}
	for index := 0; index < len(value); index++ {
		character := value[index]
		if (character < '0' || character > '9') && (character < 'a' || character > 'f') {
			return false
		}
	}
	return true
}
