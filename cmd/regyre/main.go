package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io/fs"
	"log"
	"net"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"runtime"
	"strings"
	"syscall"
	"time"

	_ "github.com/jackc/pgx/v5/stdlib"
	"github.com/xswt442-cmd/regyre/internal/app"
	"github.com/xswt442-cmd/regyre/internal/httpapi"
	"github.com/xswt442-cmd/regyre/internal/localapp"
	"github.com/xswt442-cmd/regyre/internal/store/postgres"
	"github.com/xswt442-cmd/regyre/internal/store/sqlite"
	"github.com/xswt442-cmd/regyre/web"
)

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := run(ctx, os.Args[1:]); err != nil {
		log.Fatal(err)
	}
}

func run(ctx context.Context, args []string) error {
	if len(args) > 0 && args[0] == "healthcheck" {
		return runHealthcheck(ctx, args[1:])
	}
	migrateOnly := false
	flagArgs := args
	if len(args) > 0 && args[0] == "migrate" {
		migrateOnly = true
		flagArgs = args[1:]
	}

	fsFlags := flag.NewFlagSet("regyre", flag.ContinueOnError)
	dbFlag := fsFlags.String("db", "", "SQLite database file path (overrides DATABASE_URL and REGYRE_SQLITE_PATH)")
	addrFlag := fsFlags.String("addr", "", "HTTP listen address (overrides REGYRE_ADDR)")
	openFlag := fsFlags.Bool("open", false, "Open the local web UI in the default browser")
	container := fsFlags.Bool("container", false, "Listen inside a private container network with the same port published on host loopback")
	if err := fsFlags.Parse(flagArgs); err != nil {
		return err
	}
	if fsFlags.NArg() > 0 {
		return errors.New("usage: regyre [migrate|healthcheck] [--db path] [--addr host:port] [--open] [--container]")
	}

	var config serverConfig
	var err error
	if migrateOnly {
		config, err = loadMigrateConfig(*container)
	} else {
		config, err = loadServerConfigWithFlags(*container, *addrFlag)
	}
	if err != nil {
		return err
	}

	db, store, pgStore, dbDesc, err := openAndMigrateStore(ctx, config, *dbFlag, *container)
	if err != nil {
		return err
	}
	defer db.Close()

	if migrateOnly {
		return nil
	}

	var webFS fs.FS
	if !config.Hosted {
		if webDir := strings.TrimSpace(os.Getenv("REGYRE_WEB_DIR")); webDir != "" {
			webFS = os.DirFS(webDir)
		} else {
			webFS, err = web.DistFS()
			if err != nil {
				return fmt.Errorf("load embedded web assets: %w", err)
			}
		}
	}

	bind := config.Addr
	if *container {
		bind, err = containerBindAddr(bind)
		if err != nil {
			return err
		}
	}
	listener, err := net.Listen("tcp", bind)
	if err != nil {
		return fmt.Errorf("listen: %w", err)
	}
	defer listener.Close()

	listenOrigin := "http://" + listener.Addr().String()
	if *container {
		listenOrigin = "http://" + loopbackOriginAddr(config.Addr)
	}
	server := buildHTTPServer(config, store, pgStore, webFS, listenOrigin)

	log.Printf("regyre listening at %s", listenOrigin)
	log.Printf("regyre mcp at %s/mcp", listenOrigin)
	log.Printf("regyre database: %s", dbDesc)

	openEnv := strings.TrimSpace(os.Getenv("REGYRE_OPEN"))
	shouldOpen := *openFlag || openEnv == "1" || strings.EqualFold(openEnv, "true")
	if shouldOpen && !config.Hosted {
		go openBrowser(listenOrigin)
	}

	result := make(chan error, 1)
	go func() { result <- server.Serve(listener) }()
	select {
	case err := <-result:
		return err
	case <-ctx.Done():
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := server.Shutdown(shutdownCtx); err != nil {
			_ = server.Close()
			return err
		}
		return nil
	}
}

func openAndMigrateStore(
	ctx context.Context,
	config serverConfig,
	dbFlag string,
	container bool,
) (*sql.DB, app.Store, *postgres.Store, string, error) {
	sqliteOverride := strings.TrimSpace(dbFlag)
	dsn := os.Getenv("DATABASE_URL")
	if config.Hosted && sqliteOverride != "" {
		return nil, nil, nil, "", errors.New("--db cannot be used in hosted mode")
	}
	if container && (config.Hosted || sqliteOverride != "" || dsn == "") {
		return nil, nil, nil, "", errors.New("--container requires local mode and DATABASE_URL")
	}
	if sqliteOverride == "" && dsn != "" {
		db, err := sql.Open("pgx", dsn)
		if err != nil {
			return nil, nil, nil, "", errors.New("invalid DATABASE_URL")
		}
		db.SetMaxOpenConns(12)
		db.SetMaxIdleConns(6)
		db.SetConnMaxLifetime(30 * time.Minute)
		db.SetConnMaxIdleTime(5 * time.Minute)
		migrationCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
		err = postgres.Migrate(migrationCtx, db)
		cancel()
		if err != nil {
			_ = db.Close()
			return nil, nil, nil, "", err
		}
		pgStore := postgres.NewStore(db)
		return db, pgStore, pgStore, "PostgreSQL (DATABASE_URL)", nil
	}
	if config.Hosted {
		return nil, nil, nil, "", errors.New("DATABASE_URL is required in hosted mode")
	}
	sqlitePath := sqliteOverride
	if sqlitePath == "" {
		sqlitePath = strings.TrimSpace(os.Getenv("REGYRE_SQLITE_PATH"))
	}
	if sqlitePath == "" {
		var err error
		sqlitePath, err = localapp.DefaultSQLitePath()
		if err != nil {
			return nil, nil, nil, "", fmt.Errorf("specify --db: %w", err)
		}
	}
	db, err := sqlite.Open(sqlitePath)
	if err != nil {
		return nil, nil, nil, "", err
	}
	migrationCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
	err = sqlite.Migrate(migrationCtx, db)
	cancel()
	if err != nil {
		_ = db.Close()
		return nil, nil, nil, "", err
	}
	return db, sqlite.NewStore(db), nil, sqlitePath, nil
}

func buildHTTPServer(
	config serverConfig,
	store app.Store,
	pgStore *postgres.Store,
	webFS fs.FS,
	listenOrigin string,
) *http.Server {
	origin := listenOrigin
	var gateway *httpapi.Gateway
	if config.Hosted {
		origin = config.PublicOrigin
		gateway = &httpapi.Gateway{
			PublicOrigin:  origin,
			OriginHost:    config.OriginHost,
			Secret:        config.GatewaySecret,
			OwnerEmail:    config.OwnerEmail,
			OwnerPassword: config.OwnerPassword,
			SessionStore:  pgStore,
		}
	}
	return localapp.NewHTTPServer(store, webFS, origin, config.Hosted, gateway)
}

func runHealthcheck(ctx context.Context, args []string) error {
	fsFlags := flag.NewFlagSet("regyre healthcheck", flag.ContinueOnError)
	addrFlag := fsFlags.String("addr", "", "HTTP server address to probe (overrides REGYRE_ADDR)")
	if err := fsFlags.Parse(args); err != nil {
		return err
	}
	if fsFlags.NArg() > 0 {
		return errors.New("usage: regyre healthcheck [--addr host:port]")
	}

	addr := strings.TrimSpace(*addrFlag)
	if addr == "" {
		addr = strings.TrimSpace(os.Getenv("REGYRE_ADDR"))
	}
	if addr == "" {
		addr = defaultServerAddr
	}
	addr = loopbackOriginAddr(addr)

	reqCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, "http://"+addr+"/readyz", nil)
	if err != nil {
		return fmt.Errorf("healthcheck request: %w", err)
	}
	if os.Getenv("REGYRE_MODE") == "hosted" {
		if originHost := strings.TrimSpace(os.Getenv("REGYRE_ORIGIN_HOST")); originHost != "" {
			req.Host = originHost
		}
		if secret := os.Getenv("REGYRE_GATEWAY_SECRET"); secret != "" {
			req.Header.Set("X-Regyre-Gateway-Secret", secret)
		}
		req.Header.Set("X-Regyre-Client", "owner")
	}

	client := &http.Client{Timeout: 3 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return fmt.Errorf("healthcheck failed: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("healthcheck returned HTTP %d", resp.StatusCode)
	}
	var payload struct {
		Ready bool `json:"ready"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&payload); err != nil {
		return fmt.Errorf("healthcheck invalid JSON: %w", err)
	}
	if !payload.Ready {
		return errors.New("healthcheck reported not ready")
	}
	return nil
}

func openBrowser(targetURL string) {
	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "windows":
		cmd = exec.Command("rundll32", "url.dll,FileProtocolHandler", targetURL)
	case "darwin":
		cmd = exec.Command("open", targetURL)
	default:
		cmd = exec.Command("xdg-open", targetURL)
	}
	if err := cmd.Run(); err != nil {
		log.Printf("open browser: %v", err)
	}
}
