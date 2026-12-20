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

func TestMigrate00005RoundTripAndFKRollback(t *testing.T) {
	t.Run("v4 to v5 to v4 to v5 preserves data", func(t *testing.T) {
		ctx := t.Context()
		db, err := Open(filepath.Join(t.TempDir(), "roundtrip.db"))
		if err != nil {
			t.Fatal(err)
		}
		defer db.Close()

		provider, err := newProvider(db)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := provider.UpTo(ctx, 4); err != nil {
			t.Fatalf("UpTo(4): %v", err)
		}
		const (
			bookID   = "11111111-1111-4111-8111-111111111111"
			branchID = "22222222-2222-4222-8222-222222222222"
			eventID  = "33333333-3333-4333-8333-333333333333"
		)
		tx, err := db.BeginTx(ctx, nil)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO books (id, title, description, created_at, updated_at, baseline_branch_id, latest_append_branch_id, latest_append_event_id, revision, visibility, change_version)
			VALUES (?, 'Roundtrip', 'desc', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z', ?, ?, ?, 1, 'private', 1)
		`, bookID, branchID, branchID, eventID); err != nil {
			_ = tx.Rollback()
			t.Fatal(err)
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO branches (id, book_id, name, head_event_id, baseline)
			VALUES (?, ?, 'Baseline', ?, 1)
		`, branchID, bookID, eventID); err != nil {
			_ = tx.Rollback()
			t.Fatal(err)
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO events (id, branch_id, title, body, event_kind, created_at)
			VALUES (?, ?, 'Root', 'Body', 'baseline', '2026-01-01T00:00:00Z')
		`, eventID, branchID); err != nil {
			_ = tx.Rollback()
			t.Fatal(err)
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO append_operations (branch_id, operation_id, request_payload, event_id, result, created_at)
			VALUES (?, 'op-rt-1', '{"ok":true}', ?, '{"ok":true}', '2026-01-01T00:00:00Z')
		`, branchID, eventID); err != nil {
			_ = tx.Rollback()
			t.Fatal(err)
		}
		if err := tx.Commit(); err != nil {
			t.Fatal(err)
		}

		if err := Migrate(ctx, db); err != nil {
			t.Fatalf("Migrate v4->v5: %v", err)
		}
		if _, err := provider.DownTo(ctx, 4); err != nil {
			t.Fatalf("DownTo(4): %v", err)
		}
		if err := Migrate(ctx, db); err != nil {
			t.Fatalf("re-Migrate v4->v5: %v", err)
		}

		var gotTitle, gotLatestEvent string
		if err := db.QueryRowContext(ctx, `SELECT title, latest_append_event_id FROM books WHERE id = ?`, bookID).Scan(&gotTitle, &gotLatestEvent); err != nil {
			t.Fatal(err)
		}
		if gotTitle != "Roundtrip" || gotLatestEvent != eventID {
			t.Fatalf("unexpected row after roundtrip: title=%q latest=%q", gotTitle, gotLatestEvent)
		}
	})

	t.Run("mismatched latest_append rolls back without recording version 5", func(t *testing.T) {
		ctx := t.Context()
		db, err := Open(filepath.Join(t.TempDir(), "bad-v4.db"))
		if err != nil {
			t.Fatal(err)
		}
		defer db.Close()

		provider, err := newProvider(db)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := provider.UpTo(ctx, 4); err != nil {
			t.Fatalf("UpTo(4): %v", err)
		}
		const (
			bookID  = "44444444-4444-4444-8444-444444444444"
			baseID  = "55555555-5555-4555-8555-555555555555"
			forkID  = "66666666-6666-4666-8666-666666666666"
			eventID = "77777777-7777-4777-8777-777777777777"
		)
		tx, err := db.BeginTx(ctx, nil)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO books (id, title, description, created_at, updated_at, baseline_branch_id, latest_append_branch_id, latest_append_event_id, revision, visibility, change_version)
			VALUES (?, 'Dirty', '', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z', ?, ?, ?, 1, 'private', 1)
		`, bookID, baseID, forkID, eventID); err != nil {
			_ = tx.Rollback()
			t.Fatal(err)
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO branches (id, book_id, name, head_event_id, baseline)
			VALUES (?, ?, 'Baseline', ?, 1)
		`, baseID, bookID, eventID); err != nil {
			_ = tx.Rollback()
			t.Fatal(err)
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO branches (id, book_id, name, head_event_id, baseline, parent_branch_id, fork_event_id, hypothesis)
			VALUES (?, ?, 'Fork', ?, 0, ?, ?, 'h')
		`, forkID, bookID, eventID, baseID, eventID); err != nil {
			_ = tx.Rollback()
			t.Fatal(err)
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO events (id, branch_id, title, body, event_kind, created_at)
			VALUES (?, ?, 'Root', 'Body', 'baseline', '2026-01-01T00:00:00Z')
		`, eventID, baseID); err != nil {
			_ = tx.Rollback()
			t.Fatal(err)
		}
		if err := tx.Commit(); err != nil {
			t.Fatal(err)
		}

		if err := Migrate(ctx, db); err == nil {
			t.Fatal("expected Migrate v4->v5 to fail on mismatched latest_append")
		}
		// Must still fail on second attempt (version 5 was NOT committed).
		if err := Migrate(ctx, db); err == nil {
			t.Fatal("expected second Migrate attempt to also fail instead of silently passing")
		}
		var fkOn int
		if err := db.QueryRowContext(ctx, "PRAGMA foreign_keys").Scan(&fkOn); err != nil || fkOn != 1 {
			t.Fatalf("PRAGMA foreign_keys = %d (err=%v), want 1", fkOn, err)
		}
		version, err := provider.GetDBVersion(ctx)
		if err != nil {
			t.Fatal(err)
		}
		if version != 4 {
			t.Fatalf("goose DB version = %d, want 4", version)
		}
	})
}

func TestUpdateEventWrongBookReturnsNotFoundAndPreservesSources(t *testing.T) {
	ctx := t.Context()
	db, err := Open(filepath.Join(t.TempDir(), "update-event.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := Migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	store := NewStore(db)
	svc := app.New(store)
	b1, err := svc.CreateBook(ctx, "Book 1", "")
	if err != nil {
		t.Fatal(err)
	}
	b2, err := svc.CreateBook(ctx, "Book 2", "")
	if err != nil {
		t.Fatal(err)
	}
	appended, err := svc.Append(ctx, b1.ID, b1.BaselineBranchID, app.AppendInput{
		ExpectedRevision: b1.Revision,
		OperationID:      "src-op",
		Event: app.EventInput{
			Title:   "Original",
			Body:    "Original body",
			Sources: []app.Source{{Label: "Keep", URL: "https://example.test/keep"}},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	err = store.WriteTx(ctx, func(repo app.WriteRepo) error {
		return repo.UpdateEvent(ctx, b2.ID, appended.Event.ID, app.EventInput{
			Title: "Clobbered",
			Body:  "Clobbered body",
		})
	})
	if !errors.Is(err, app.ErrNotFound) {
		t.Fatalf("repo.UpdateEvent wrong book = %v, want ErrNotFound", err)
	}
	var srcCount int
	if err := db.QueryRowContext(ctx, `SELECT count(*) FROM event_sources WHERE event_id = ?`, appended.Event.ID).Scan(&srcCount); err != nil {
		t.Fatal(err)
	}
	if srcCount != 1 {
		t.Fatalf("event_sources count = %d, want 1 (must not be deleted on wrong-book UpdateEvent)", srcCount)
	}
}
