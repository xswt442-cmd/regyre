package postgres_test

import (
	"context"
	"database/sql"
	"errors"
	"io/fs"
	"os"
	"testing"
	"time"

	_ "github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"
	"github.com/pressly/goose/v3/lock"
	"github.com/xswt442-cmd/regyre/internal/app"
	"github.com/xswt442-cmd/regyre/internal/store/postgres"
)

func TestPostgresMigrateUpDownAndConstraints(t *testing.T) {
	dsn := os.Getenv("REGYRE_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("REGYRE_TEST_DATABASE_URL is not set")
	}

	db, err := sql.Open("pgx", dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	// Ensure clean up/down/up cycle via goose.
	if err := postgres.Migrate(ctx, db); err != nil {
		t.Fatalf("initial Migrate: %v", err)
	}

	// Verify DownTo(0) -> Up roundtrip using the embedded migrations.
	// Note: goose.Provider uses the same migrations dir via postgres.Migrate,
	// so we also verify 00009 constraints and DeleteBook after full Up.
	migrations, err := fs.Sub(os.DirFS("migrations"), ".")
	if err != nil {
		t.Fatal(err)
	}
	locker, err := lock.NewPostgresSessionLocker()
	if err != nil {
		t.Fatal(err)
	}
	provider, err := goose.NewProvider(goose.DialectPostgres, db, migrations, goose.WithSessionLocker(locker))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.ExecContext(ctx, "TRUNCATE TABLE books CASCADE"); err != nil {
		t.Fatalf("truncate books before DownTo(0): %v", err)
	}
	if _, err := provider.DownTo(ctx, 0); err != nil {
		t.Fatalf("goose DownTo(0) failed: %v", err)
	}
	if err := postgres.Migrate(ctx, db); err != nil {
		t.Fatalf("re-Migrate after DownTo(0) failed: %v", err)
	}

	store := postgres.NewStore(db)
	epoch1, err := store.OwnerSessionEpoch(ctx)
	if err != nil {
		t.Fatalf("OwnerSessionEpoch: %v", err)
	}
	epoch2, err := store.RotateOwnerSessionEpoch(ctx)
	if err != nil {
		t.Fatalf("RotateOwnerSessionEpoch: %v", err)
	}
	if epoch2 != epoch1+1 {
		t.Fatalf("expected epoch %d, got %d", epoch1+1, epoch2)
	}

	svc := app.New(store)
	book, err := svc.CreateBook(ctx, "PG Constraints", "test")
	if err != nil {
		t.Fatal(err)
	}
	res, err := svc.Append(ctx, book.ID, book.BaselineBranchID, app.AppendInput{
		ExpectedRevision: book.Revision,
		OperationID:      "pg-op-1",
		Event:            app.EventInput{Title: "E1", Body: "B1"},
	})
	if err != nil {
		t.Fatal(err)
	}
	fork, err := svc.Fork(ctx, book.ID, book.BaselineBranchID, app.ForkInput{
		EventID:    res.Event.ID,
		Name:       "Fork",
		Hypothesis: "valid hypothesis",
	})
	if err != nil {
		t.Fatal(err)
	}

	// Non-baseline branch with empty hypothesis must fail branches_lineage_hypothesis_check.
	if _, err := db.ExecContext(ctx, `
		INSERT INTO branches (book_id, name, baseline, parent_branch_id, fork_event_id, hypothesis)
		VALUES ($1, 'Invalid', false, $2, $3, '   ')
	`, book.ID, book.BaselineBranchID, res.Event.ID); err == nil {
		t.Fatalf("expected branches_lineage_hypothesis_check failure for empty hypothesis")
	}

	// Self-referential event predecessor_id = id must fail events_predecessor_not_self_check.
	if _, err := db.ExecContext(ctx, `
		INSERT INTO events (id, branch_id, predecessor_id, title, body, event_kind)
		VALUES ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', $1, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'Self', 'Body', 'baseline')
	`, book.BaselineBranchID); err == nil {
		t.Fatalf("expected events_predecessor_not_self_check failure")
	}

	// Direct repo.UpdateEvent with wrong bookID must return ErrNotFound without deleting event_sources.
	otherBook, err := svc.CreateBook(ctx, "PG Other", "")
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		if cur, err := svc.GetBook(ctx, otherBook.ID); err == nil {
			_, _ = svc.DeleteBook(ctx, otherBook.ID, app.DeleteInput{
				Confirm: true, ExpectedRevision: cur.Revision, ExpectedChangeVersion: cur.ChangeVersion,
			})
		}
	}()
	sourced, err := svc.Append(ctx, book.ID, book.BaselineBranchID, app.AppendInput{
		ExpectedRevision: book.Revision,
		OperationID:      "pg-src-op",
		ExpectedHeadID:   &res.Event.ID,
		Event: app.EventInput{
			Title:   "Sourced",
			Body:    "Body",
			Sources: []app.Source{{Label: "Keep", URL: "https://example.test/keep"}},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	err = store.WriteTx(ctx, func(repo app.WriteRepo) error {
		return repo.UpdateEvent(ctx, otherBook.ID, sourced.Event.ID, app.EventInput{
			Title: "Wrong",
			Body:  "Wrong",
		})
	})
	if !errors.Is(err, app.ErrNotFound) {
		t.Fatalf("PG repo.UpdateEvent wrong book = %v, want ErrNotFound", err)
	}
	var pgSrcCount int
	if err := db.QueryRowContext(ctx, `SELECT count(*) FROM event_sources WHERE event_id = $1`, sourced.Event.ID).Scan(&pgSrcCount); err != nil {
		t.Fatal(err)
	}
	if pgSrcCount != 1 {
		t.Fatalf("PG event_sources count = %d, want 1", pgSrcCount)
	}

	// DeleteBook with forked branch must succeed without violating branches_lineage_hypothesis_check.
	updatedBook, err := svc.GetBook(ctx, book.ID)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.DeleteBook(ctx, book.ID, app.DeleteInput{
		Confirm:               true,
		ExpectedRevision:      updatedBook.Revision,
		ExpectedChangeVersion: updatedBook.ChangeVersion,
	}); err != nil {
		t.Fatalf("DeleteBook with forked branch failed: %v", err)
	}
	_ = fork
}
