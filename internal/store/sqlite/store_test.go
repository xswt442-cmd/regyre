package sqlite

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/xswt442-cmd/regyre/internal/app"
)

func TestOpenPragmasAndPoolConfig(t *testing.T) {
	filePath := filepath.Join(t.TempDir(), "pool.db")
	db, err := Open(filePath)
	if err != nil {
		t.Fatalf("Open file db: %v", err)
	}
	defer db.Close()

	if got := db.Stats().MaxOpenConnections; got != 4 {
		t.Fatalf("file MaxOpenConnections = %d, want 4", got)
	}
	var busyTimeout int
	if err := db.QueryRow("PRAGMA busy_timeout").Scan(&busyTimeout); err != nil || busyTimeout != 5000 {
		t.Fatalf("PRAGMA busy_timeout = %d (err=%v), want 5000", busyTimeout, err)
	}
	var journalMode string
	if err := db.QueryRow("PRAGMA journal_mode").Scan(&journalMode); err != nil || journalMode != "wal" {
		t.Fatalf("PRAGMA journal_mode = %q (err=%v), want wal", journalMode, err)
	}
	var fk int
	if err := db.QueryRow("PRAGMA foreign_keys").Scan(&fk); err != nil || fk != 1 {
		t.Fatalf("PRAGMA foreign_keys = %d (err=%v), want 1", fk, err)
	}

	memDB, err := Open(":memory:")
	if err != nil {
		t.Fatalf("Open memory db: %v", err)
	}
	defer memDB.Close()

	if got := memDB.Stats().MaxOpenConnections; got != 1 {
		t.Fatalf("memory MaxOpenConnections = %d, want 1", got)
	}
}

func TestWriteTxLockCancellation(t *testing.T) {
	db, err := Open(filepath.Join(t.TempDir(), "lock.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := Migrate(t.Context(), db); err != nil {
		t.Fatal(err)
	}

	store := NewStore(db)
	entered := make(chan struct{})
	release := make(chan struct{})
	done1 := make(chan error, 1)

	go func() {
		done1 <- store.WriteTx(context.Background(), func(app.WriteRepo) error {
			close(entered)
			<-release
			return nil
		})
	}()

	<-entered

	ctx, cancel := context.WithTimeout(context.Background(), 40*time.Millisecond)
	defer cancel()
	start := time.Now()
	err = store.WriteTx(ctx, func(app.WriteRepo) error {
		return nil
	})
	elapsed := time.Since(start)
	if !errors.Is(err, context.DeadlineExceeded) {
		close(release)
		t.Fatalf("expected context.DeadlineExceeded, got %v", err)
	}
	if elapsed > 500*time.Millisecond {
		close(release)
		t.Fatalf("WriteTx cancellation took too long: %v", elapsed)
	}

	close(release)
	if err := <-done1; err != nil {
		t.Fatalf("holder WriteTx failed: %v", err)
	}
}

func TestFileStoreHighConcurrencyReadWrite(t *testing.T) {
	db, err := Open(filepath.Join(t.TempDir(), "concurrent.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := Migrate(t.Context(), db); err != nil {
		t.Fatal(err)
	}

	svc := app.New(NewStore(db))
	ctx := context.Background()
	seedBook, err := svc.CreateBook(ctx, "Seed", "concurrency")
	if err != nil {
		t.Fatal(err)
	}

	var wg sync.WaitGroup
	errCh := make(chan error, 12*15)

	for w := range 4 {
		wg.Add(1)
		go func(worker int) {
			defer wg.Done()
			for i := range 10 {
				if _, err := svc.CreateBook(ctx, fmt.Sprintf("Book %d-%d", worker, i), "desc"); err != nil {
					errCh <- err
					return
				}
			}
		}(w)
	}
	for r := range 8 {
		wg.Add(1)
		go func(reader int) {
			defer wg.Done()
			for range 15 {
				if _, err := svc.ReadContext(ctx, seedBook.ID, seedBook.BaselineBranchID, app.ContextInput{Limit: 10}); err != nil {
					errCh <- err
					return
				}
			}
		}(r)
	}

	wg.Wait()
	close(errCh)
	for err := range errCh {
		t.Fatalf("concurrent file-mode operation failed: %v", err)
	}
}

func TestMigrateQuickCheckAndConstraints00005(t *testing.T) {
	ctx := t.Context()
	db, err := Open(filepath.Join(t.TempDir(), "constraints.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	if err := Migrate(ctx, db); err != nil {
		t.Fatalf("initial Migrate: %v", err)
	}
	// Second Migrate runs with len(applied) == 0 -> PRAGMA quick_check path.
	if err := Migrate(ctx, db); err != nil {
		t.Fatalf("second Migrate (quick_check): %v", err)
	}

	svc := app.New(NewStore(db))
	book, err := svc.CreateBook(ctx, "Constraints", "test")
	if err != nil {
		t.Fatal(err)
	}
	res1, err := svc.Append(ctx, book.ID, book.BaselineBranchID, app.AppendInput{
		ExpectedRevision: book.Revision,
		OperationID:      "op-1",
		Event:            app.EventInput{Title: "E1", Body: "B1"},
	})
	if err != nil {
		t.Fatal(err)
	}
	fork, err := svc.Fork(ctx, book.ID, book.BaselineBranchID, app.ForkInput{
		EventID:    res1.Event.ID,
		Name:       "Fork",
		Hypothesis: "test",
	})
	if err != nil {
		t.Fatal(err)
	}

	// Mismatched (latest_append_branch_id, latest_append_event_id) must fail composite FK on commit.
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	_, err = tx.ExecContext(ctx, `
		UPDATE books SET latest_append_branch_id = ?, latest_append_event_id = ? WHERE id = ?
	`, fork.ID, res1.Event.ID, book.ID)
	if err == nil {
		err = tx.Commit()
	} else {
		_ = tx.Rollback()
	}
	if err == nil {
		t.Fatalf("expected composite FK failure for mismatched latest_append_branch_id/event_id")
	}

	// Duplicate event_id in append_operations must fail UNIQUE constraint.
	if _, err := db.ExecContext(ctx, `
		INSERT INTO append_operations (branch_id, operation_id, request_payload, event_id, result, created_at)
		VALUES (?, 'op-dup', '{"ok":true}', ?, '{"ok":true}', '2026-01-01T00:00:00.000000Z')
	`, book.BaselineBranchID, res1.Event.ID); err == nil {
		t.Fatalf("expected UNIQUE constraint failure for duplicate append_operations.event_id")
	}

	// Non-object JSON in append_operations.request_payload must fail CHECK constraint.
	if _, err := db.ExecContext(ctx, `
		INSERT INTO append_operations (branch_id, operation_id, request_payload, event_id, result, created_at)
		VALUES (?, 'op-bad-json', '[]', ?, NULL, '2026-01-01T00:00:00.000000Z')
	`, fork.ID, res1.Event.ID); err == nil {
		t.Fatalf("expected CHECK constraint failure for array request_payload")
	}
}

func TestJSONEqualLargeIntegerPrecision(t *testing.T) {
	a := []byte(`{"expectedRevision":9007199254740993}`)
	b := []byte(`{"expectedRevision":9007199254740992}`)
	if jsonEqual(a, b) {
		t.Fatalf("jsonEqual lost 64-bit integer precision: treated %s and %s as equal", a, b)
	}
	if !jsonEqual(a, []byte(`{"expectedRevision":9007199254740993}`)) {
		t.Fatalf("jsonEqual rejected identical large integers")
	}
}
