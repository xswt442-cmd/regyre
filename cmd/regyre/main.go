package main

import (
	"context"
	"database/sql"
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
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"time"

	_ "github.com/jackc/pgx/v5/stdlib"
	"github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/xswt442-cmd/regyre/internal/app"
	"github.com/xswt442-cmd/regyre/internal/httpapi"
	"github.com/xswt442-cmd/regyre/internal/mcpapi"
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
	migrateOnly := false
	flagArgs := args
	if len(args) > 0 && args[0] == "migrate" {
		migrateOnly = true
		flagArgs = args[1:]
	}

	fsFlags := flag.NewFlagSet("regyre", flag.ContinueOnError)
	dbFlag := fsFlags.String("db", "", "SQLite database file path (when DATABASE_URL is unset)")
	addrFlag := fsFlags.String("addr", "", "HTTP listen address (overrides REGYRE_ADDR)")
	openFlag := fsFlags.Bool("open", false, "Open the local web UI in the default browser")
	if err := fsFlags.Parse(flagArgs); err != nil {
		return err
	}
	if fsFlags.NArg() > 0 {
		return errors.New("usage: regyre [migrate] [--db path] [--addr host:port] [--open]")
	}

	config, err := loadServerConfig()
	if err != nil {
		return err
	}
	if *addrFlag != "" {
		if err := validateServerAddr(*addrFlag); err != nil {
			return err
		}
		config.Addr = *addrFlag
	}

	var db *sql.DB
	var store app.Store
	var dbDesc string

	dsn := os.Getenv("DATABASE_URL")
	if dsn != "" {
		db, err = sql.Open("pgx", dsn)
		if err != nil {
			return errors.New("invalid DATABASE_URL")
		}
		defer db.Close()
		db.SetMaxOpenConns(12)
		migrationCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
		err = postgres.Migrate(migrationCtx, db)
		cancel()
		if err != nil {
			return err
		}
		store = postgres.NewStore(db)
		dbDesc = "PostgreSQL (DATABASE_URL)"
	} else {
		if config.Hosted {
			return errors.New("DATABASE_URL is required in hosted mode")
		}
		sqlitePath := strings.TrimSpace(*dbFlag)
		if sqlitePath == "" {
			sqlitePath = strings.TrimSpace(os.Getenv("REGYRE_SQLITE_PATH"))
		}
		if sqlitePath == "" {
			sqlitePath = defaultSQLitePath()
		}
		db, err = sqlite.Open(sqlitePath)
		if err != nil {
			return err
		}
		defer db.Close()
		migrationCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
		err = sqlite.Migrate(migrationCtx, db)
		cancel()
		if err != nil {
			return err
		}
		store = sqlite.NewStore(db)
		dbDesc = sqlitePath
	}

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

	listener, err := net.Listen("tcp", config.Addr)
	if err != nil {
		return fmt.Errorf("listen: %w", err)
	}
	defer listener.Close()

	service := app.New(store)
	listenOrigin := "http://" + listener.Addr().String()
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
		}
	}
	toolServer := mcpapi.NewServer(service, origin)
	toolHandler := mcp.NewStreamableHTTPHandler(func(*http.Request) *mcp.Server {
		return toolServer
	}, &mcp.StreamableHTTPOptions{
		JSONResponse:        true,
		SessionTimeout:      15 * time.Minute,
		MaxRequestBodyBytes: 64 << 20,
		// The hosted gateway validates the exact origin Host before dispatching to MCP.
		DisableLocalhostProtection: config.Hosted,
	})
	server := &http.Server{
		Handler:           httpapi.Handler(service, store.Ping, webFS, toolHandler, gateway),
		ReadHeaderTimeout: 5 * time.Second,
		IdleTimeout:       60 * time.Second,
	}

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
		return server.Shutdown(shutdownCtx)
	}
}

func defaultSQLitePath() string {
	dir, err := os.UserConfigDir()
	if err != nil || dir == "" {
		return "regyre.db"
	}
	return filepath.Join(dir, "regyre", "regyre.db")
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
	if err := cmd.Start(); err != nil {
		log.Printf("open browser: %v", err)
	}
}
