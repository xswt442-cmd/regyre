package main

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	_ "github.com/jackc/pgx/v5/stdlib"
	"github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/xswt442-cmd/regyre/internal/app"
	"github.com/xswt442-cmd/regyre/internal/httpapi"
	"github.com/xswt442-cmd/regyre/internal/mcpapi"
	"github.com/xswt442-cmd/regyre/internal/postgres"
)

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := run(ctx, os.Args[1:]); err != nil {
		log.Fatal(err)
	}
}

func run(ctx context.Context, args []string) error {
	migrateOnly := len(args) == 1 && args[0] == "migrate"
	if len(args) != 0 && !migrateOnly {
		return errors.New("usage: regyre [migrate]")
	}
	config, err := loadServerConfig()
	if err != nil {
		return err
	}
	dsn := os.Getenv("DATABASE_URL")
	if dsn == "" {
		return errors.New("DATABASE_URL is required")
	}
	db, err := sql.Open("pgx", dsn)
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
	if migrateOnly {
		return nil
	}

	listener, err := net.Listen("tcp", config.Addr)
	if err != nil {
		return fmt.Errorf("listen: %w", err)
	}
	defer listener.Close()
	service := app.New(db)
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
		Handler:           httpapi.Handler(service, db, "web/dist", toolHandler, gateway),
		ReadHeaderTimeout: 5 * time.Second,
		IdleTimeout:       60 * time.Second,
	}
	log.Printf("regyre listening at %s", listenOrigin)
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
