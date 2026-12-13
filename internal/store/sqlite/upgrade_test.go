package sqlite

import (
	"io/fs"
	"os"
	"path/filepath"
	"testing"

	"github.com/pressly/goose/v3"
	"github.com/xswt442-cmd/regyre/internal/app"
)

func TestUpgradePrivateHistory(t *testing.T) {
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "archive #1.db")
	db, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	migrations, err := fs.Sub(files, "migrations")
	if err != nil {
		t.Fatal(err)
	}
	previous, err := goose.NewProvider(goose.DialectSQLite3, db, migrations)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = previous.UpTo(ctx, 1); err != nil {
		t.Fatal(err)
	}
	const book = "30fb8c54-f71b-400d-bf8f-d2b5f25721af"
	const branch = "86dc1902-e159-4572-8c28-7a11344a38be"
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	if _, err = tx.ExecContext(ctx, `INSERT INTO books (id,title,created_at,updated_at,baseline_branch_id)
 VALUES (?, 'Existing', '2025-01-01T00:00:00.000000Z','2025-01-01T00:00:00.000000Z',?)`, book, branch); err != nil {
		t.Fatal(err)
	}
	if _, err = tx.ExecContext(ctx, "INSERT INTO branches (id,book_id,name,baseline) VALUES (?,?,'Baseline',1)", branch, book); err != nil {
		t.Fatal(err)
	}
	if err = tx.Commit(); err != nil {
		t.Fatal(err)
	}
	if err = Migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	if err = db.Close(); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(path); err != nil {
		t.Fatal(err)
	}
	reopened, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	if err = Migrate(ctx, reopened); err != nil {
		t.Fatal(err)
	}
	got, err := app.New(NewStore(reopened)).GetBook(ctx, book)
	if err != nil || got.Visibility != "private" || got.Title != "Existing" || got.BaselineBranchID != branch {
		t.Fatalf("after upgrade: %+v, %v", got, err)
	}
	var mode string
	if err = reopened.QueryRow("PRAGMA journal_mode").Scan(&mode); err != nil || mode != "wal" {
		t.Fatalf("journal mode: %q %v", mode, err)
	}
}
