package app_test

import (
	"context"
	"database/sql"
	"errors"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	_ "github.com/jackc/pgx/v5/stdlib"
	"github.com/xswt442-cmd/regyre/internal/app"
	"github.com/xswt442-cmd/regyre/internal/store/postgres"
)

func TestServicePostgresLifecycle(t *testing.T) {
	dsn := os.Getenv("REGYRE_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("REGYRE_TEST_DATABASE_URL is not set")
	}

	db, err := sql.Open("pgx", dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	if err := postgres.Migrate(ctx, db); err != nil {
		t.Fatal(err)
	}

	service := app.New(postgres.NewStore(db))
	book, err := service.CreateBook(ctx, "  P2 integration  ", "transaction coverage")
	if err != nil {
		t.Fatal(err)
	}
	if book.Title != "P2 integration" || book.BaselineBranchID == "" {
		t.Fatalf("unexpected book: %+v", book)
	}

	branches, err := service.ListBranches(ctx, book.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(branches) != 1 || !branches[0].Baseline || branches[0].HeadEventID != nil {
		t.Fatalf("unexpected baseline branches: %+v", branches)
	}
	branch := branches[0]

	history, err := service.ReadBranch(ctx, book.ID, branch.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(history.Events) != 0 {
		t.Fatalf("new baseline has events: %+v", history.Events)
	}

	firstInput := app.AppendInput{
		ExpectedRevision: history.Revision,
		OperationID:      "integration-first",
		ExpectedHeadID:   nil,
		Event: app.EventInput{
			Title:       "First event",
			Body:        "First body",
			DisplayTime: "1840",
			Sources: []app.Source{{
				Label: "Archive",
				URL:   "https://example.test/archive",
			}},
		},
	}
	if history.Revision != book.Revision || history.Revision < 1 {
		t.Fatalf("initial revision mismatch: book %d, history %d", book.Revision, history.Revision)
	}
	missing := firstInput
	missing.ExpectedRevision = 0
	if _, err := service.Append(ctx, book.ID, branch.ID, missing); !errors.Is(err, app.ErrInvalid) {
		t.Fatalf("append without revision: %v", err)
	}
	first, err := service.Append(ctx, book.ID, branch.ID, firstInput)
	if err != nil {
		t.Fatal(err)
	}

	replayed, err := service.Append(ctx, book.ID, branch.ID, firstInput)
	if err != nil {
		t.Fatal(err)
	}
	if replayed.Event.ID != first.Event.ID || replayed.HeadEventID != first.HeadEventID {
		t.Fatalf("idempotent replay changed result: first=%+v replay=%+v", first, replayed)
	}

	normalizedTitle := firstInput
	normalizedTitle.Event.Title = " First event "
	replayed, err = service.Append(ctx, book.ID, branch.ID, normalizedTitle)
	if err != nil {
		t.Fatalf("normalized payload error = %v, want idempotent replay", err)
	}
	if replayed.Event.ID != first.Event.ID {
		t.Fatalf("normalized replay event = %s, want %s", replayed.Event.ID, first.Event.ID)
	}

	changedPayload := firstInput
	changedPayload.Event.Title = "Different event"
	_, err = service.Append(ctx, book.ID, branch.ID, changedPayload)
	var conflict *app.ConflictError
	if !errors.As(err, &conflict) {
		t.Fatalf("changed payload error = %v, want ConflictError", err)
	}

	uppercaseHead := strings.ToUpper(first.Event.ID)
	second, err := service.Append(ctx, book.ID, branch.ID, app.AppendInput{
		ExpectedRevision: 1,
		OperationID:      "integration-second",
		ExpectedHeadID:   &uppercaseHead,
		Event: app.EventInput{
			Title: "Second event",
			Body:  "Second body",
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if second.Event.PredecessorID == nil || *second.Event.PredecessorID != first.Event.ID {
		t.Fatalf("second predecessor = %v, want %s", second.Event.PredecessorID, first.Event.ID)
	}

	replayed, err = service.Append(ctx, book.ID, branch.ID, firstInput)
	if err != nil {
		t.Fatal(err)
	}
	if replayed.Event.ID != first.Event.ID {
		t.Fatalf("late replay event = %s, want %s", replayed.Event.ID, first.Event.ID)
	}

	history, err = service.ReadBranch(ctx, book.ID, branch.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(history.Events) != 2 ||
		history.Events[0].ID != first.Event.ID ||
		history.Events[1].ID != second.Event.ID {
		t.Fatalf("history order = %+v", history.Events)
	}
	if len(history.Events[0].Sources) != 1 || history.Events[0].Sources[0].URL == "" {
		t.Fatalf("history sources = %+v", history.Events[0].Sources)
	}

	raceBook, err := service.CreateBook(ctx, "P2 race", "")
	if err != nil {
		t.Fatal(err)
	}
	raceBranches, err := service.ListBranches(ctx, raceBook.ID)
	if err != nil {
		t.Fatal(err)
	}

	start := make(chan struct{})
	results := make(chan error, 2)
	var group sync.WaitGroup
	for _, operationID := range []string{"integration-race-a", "integration-race-b"} {
		group.Add(1)
		go func() {
			defer group.Done()
			<-start
			_, appendErr := service.Append(ctx, raceBook.ID, raceBranches[0].ID, app.AppendInput{
				ExpectedRevision: 1,
				OperationID:      operationID,
				Event: app.EventInput{
					Title: "Competing event",
					Body:  "Competing body",
				},
			})
			results <- appendErr
		}()
	}
	close(start)
	group.Wait()
	close(results)

	var successes, conflicts int
	for appendErr := range results {
		switch {
		case appendErr == nil:
			successes++
		case errors.As(appendErr, &conflict):
			conflicts++
		default:
			t.Fatalf("race append error = %v", appendErr)
		}
	}
	if successes != 1 || conflicts != 1 {
		t.Fatalf("race results: successes=%d conflicts=%d", successes, conflicts)
	}
}
