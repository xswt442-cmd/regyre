package localapp

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io/fs"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/xswt442-cmd/regyre/internal/app"
	"github.com/xswt442-cmd/regyre/internal/httpapi"
	"github.com/xswt442-cmd/regyre/internal/mcpapi"
	"github.com/xswt442-cmd/regyre/internal/store/sqlite"
	"github.com/xswt442-cmd/regyre/web"
)

const DefaultPort = 8080

type PortMode string

const (
	PortModeAuto  PortMode = "auto"
	PortModeFixed PortMode = "fixed"
)

var ErrPortInUse = errors.New("port already in use")

type Options struct {
	Port         int
	PortMode     PortMode
	SQLitePath   string
	WebFS        fs.FS
	MaxOpenConns int
}

type Runtime struct {
	Origin       string
	MCPURL       string
	Port         int
	PortFallback bool
	SQLitePath   string

	server    *http.Server
	listener  net.Listener
	db        *sql.DB
	serveErr  chan error
	closeOnce sync.Once
	closeErr  error
}

func (r *Runtime) Err() <-chan error {
	return r.serveErr
}

func DefaultSQLitePath() (string, error) {
	dir, err := os.UserConfigDir()
	if err != nil {
		return "", fmt.Errorf("locate user data directory: %w", err)
	}
	return filepath.Join(dir, "regyre", "regyre.db"), nil
}

func NewHTTPServer(
	store app.Store,
	webFS fs.FS,
	origin string,
	hosted bool,
	gateway *httpapi.Gateway,
) *http.Server {
	service := app.New(store)
	toolServer := mcpapi.NewServerWithMode(service, origin, hosted)
	toolHandler := mcp.NewStreamableHTTPHandler(func(*http.Request) *mcp.Server {
		return toolServer
	}, &mcp.StreamableHTTPOptions{
		JSONResponse:        true,
		SessionTimeout:      15 * time.Minute,
		MaxRequestBodyBytes: 64 << 20,
		// The hosted gateway validates the exact origin Host before dispatching to MCP.
		DisableLocalhostProtection: hosted,
	})
	return &http.Server{
		Handler:           httpapi.Handler(service, store.Ping, webFS, toolHandler, gateway),
		ReadHeaderTimeout: 5 * time.Second,
		IdleTimeout:       60 * time.Second,
	}
}

func Start(ctx context.Context, opts Options) (*Runtime, error) {
	if opts.Port < 1 || opts.Port > 65535 {
		return nil, fmt.Errorf("invalid port %d: must be between 1 and 65535", opts.Port)
	}
	portMode := opts.PortMode
	if portMode == "" {
		portMode = PortModeAuto
	}
	if portMode != PortModeAuto && portMode != PortModeFixed {
		return nil, fmt.Errorf("invalid port mode %q: must be %q or %q", opts.PortMode, PortModeAuto, PortModeFixed)
	}
	if opts.MaxOpenConns < 0 {
		return nil, fmt.Errorf("invalid max open connections %d: must be >= 0", opts.MaxOpenConns)
	}

	webFS := opts.WebFS
	if webFS == nil {
		var err error
		webFS, err = web.DistFS()
		if err != nil {
			return nil, fmt.Errorf("load embedded web assets: %w", err)
		}
	}

	sqlitePath := strings.TrimSpace(opts.SQLitePath)
	if sqlitePath == "" {
		var err error
		sqlitePath, err = DefaultSQLitePath()
		if err != nil {
			return nil, err
		}
	}

	portFallback := false
	listener, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", opts.Port))
	if err != nil {
		if isAddrInUse(err) {
			if portMode == PortModeFixed {
				return nil, fmt.Errorf("listen 127.0.0.1:%d: %w: %w", opts.Port, ErrPortInUse, err)
			}
			listener, err = net.Listen("tcp", "127.0.0.1:0")
			if err != nil {
				return nil, fmt.Errorf("listen 127.0.0.1:0 fallback: %w", err)
			}
			portFallback = true
		} else {
			return nil, fmt.Errorf("listen 127.0.0.1:%d: %w", opts.Port, err)
		}
	}

	tcpAddr, ok := listener.Addr().(*net.TCPAddr)
	if !ok {
		_ = listener.Close()
		return nil, fmt.Errorf("unexpected listener address type %T", listener.Addr())
	}
	actualPort := tcpAddr.Port

	db, err := sqlite.Open(sqlitePath)
	if err != nil {
		_ = listener.Close()
		return nil, err
	}
	if opts.MaxOpenConns > 0 {
		db.SetMaxOpenConns(opts.MaxOpenConns)
		db.SetMaxIdleConns(opts.MaxOpenConns)
	}

	migrationCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
	err = sqlite.Migrate(migrationCtx, db)
	cancel()
	if err != nil {
		_ = db.Close()
		_ = listener.Close()
		return nil, err
	}

	origin := fmt.Sprintf("http://127.0.0.1:%d", actualPort)
	server := NewHTTPServer(sqlite.NewStore(db), webFS, origin, false, nil)
	serveErr := make(chan error, 1)
	go func() {
		defer close(serveErr)
		if err := server.Serve(listener); err != nil && !errors.Is(err, http.ErrServerClosed) {
			serveErr <- err
		}
	}()

	return &Runtime{
		Origin:       origin,
		MCPURL:       origin + "/mcp",
		Port:         actualPort,
		PortFallback: portFallback,
		SQLitePath:   sqlitePath,
		server:       server,
		listener:     listener,
		db:           db,
		serveErr:     serveErr,
	}, nil
}

func (r *Runtime) Close(ctx context.Context) error {
	if r == nil {
		return nil
	}
	r.closeOnce.Do(func() {
		if ctx == nil {
			ctx = context.Background()
		}
		shutdownErr := r.server.Shutdown(ctx)
		if shutdownErr != nil {
			_ = r.server.Close()
		}
		listenerErr := r.listener.Close()
		if errors.Is(listenerErr, net.ErrClosed) {
			listenerErr = nil
		}
		var serveErr error
		if err, ok := <-r.serveErr; ok {
			serveErr = err
		}
		dbErr := r.db.Close()
		r.closeErr = errors.Join(shutdownErr, listenerErr, serveErr, dbErr)
	})
	return r.closeErr
}
