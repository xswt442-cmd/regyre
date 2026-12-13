package sqlite

import (
	"context"
	"database/sql"
	"embed"
	"fmt"
	"io/fs"
	"log"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"

	"github.com/pressly/goose/v3"
	_ "modernc.org/sqlite"
)

//go:embed migrations/*.sql
var files embed.FS

var nextMemoryDBID atomic.Uint64

func Open(path string) (*sql.DB, error) {
	if path != ":memory:" {
		dir := filepath.Dir(path)
		if dir != "" && dir != "." {
			if err := os.MkdirAll(dir, 0o755); err != nil {
				return nil, fmt.Errorf("create sqlite directory: %w", err)
			}
		}
	}

	params := url.Values{}
	params.Add("_pragma", "journal_mode(WAL)")
	params.Add("_pragma", "foreign_keys(1)")
	params.Add("_pragma", "busy_timeout(5000)")
	params.Add("_pragma", "synchronous(NORMAL)")
	params.Set("_txlock", "immediate")

	var dsn string
	if path == ":memory:" {
		dsn = fmt.Sprintf("file:regyre_mem_%d?mode=memory&cache=shared&%s", nextMemoryDBID.Add(1), params.Encode())
	} else {
		absPath, err := filepath.Abs(path)
		if err != nil {
			return nil, fmt.Errorf("resolve sqlite path: %w", err)
		}
		slashPath := filepath.ToSlash(absPath)
		if !strings.HasPrefix(slashPath, "/") {
			slashPath = "/" + slashPath
		}
		dsn = (&url.URL{Scheme: "file", Path: slashPath, RawQuery: params.Encode()}).String()
	}

	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, fmt.Errorf("open sqlite: %w", err)
	}
	db.SetMaxOpenConns(4)

	var foreignKeys int
	if err := db.QueryRow("PRAGMA foreign_keys").Scan(&foreignKeys); err != nil || foreignKeys != 1 {
		db.Close()
		return nil, fmt.Errorf("sqlite foreign_keys pragma check failed (got %d, err=%v)", foreignKeys, err)
	}
	return db, nil
}

func Migrate(ctx context.Context, db *sql.DB) error {
	migrations, err := fs.Sub(files, "migrations")
	if err != nil {
		return err
	}
	provider, err := goose.NewProvider(goose.DialectSQLite3, db, migrations)
	if err != nil {
		return err
	}
	applied, err := provider.Up(ctx)
	if err != nil {
		return fmt.Errorf("migrate SQLite: %w", err)
	}
	var fkFailures int
	rows, err := db.QueryContext(ctx, "PRAGMA foreign_key_check")
	if err != nil {
		return fmt.Errorf("sqlite foreign_key_check: %w", err)
	}
	for rows.Next() {
		fkFailures++
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return fmt.Errorf("read sqlite foreign_key_check: %w", err)
	}
	if fkFailures > 0 {
		return fmt.Errorf("sqlite foreign_key_check found %d violations", fkFailures)
	}
	var integrity string
	if err := db.QueryRowContext(ctx, "PRAGMA integrity_check").Scan(&integrity); err != nil {
		return fmt.Errorf("sqlite integrity_check: %w", err)
	}
	if integrity != "ok" {
		return fmt.Errorf("sqlite integrity_check failed: %s", integrity)
	}
	log.Printf("SQLite ready (%d migrations applied)", len(applied))
	return nil
}
