package app_test

import (
	"context"
	"database/sql"
	"errors"
	"os"
	"reflect"
	"strings"
	"testing"
	"time"

	_ "github.com/jackc/pgx/v5/stdlib"
	"github.com/xswt442-cmd/regyre/internal/app"
	"github.com/xswt442-cmd/regyre/internal/store/postgres"
)

func TestMaintenancePostgresRevisionsAndSharedEventConfirmation(t *testing.T) {
	ctx, _, service := openMaintenancePostgres(t)

	book, baseline := createMaintenanceBook(t, ctx, service, "Maintenance revisions")
	updatedBook, err := service.UpdateBook(ctx, book.ID, app.BookEdit{
		Title:            "  Maintenance revisions updated  ",
		Description:      "edited description",
		ExpectedRevision: 1,
	})
	if err != nil {
		t.Fatal(err)
	}
	if updatedBook.Revision != 2 || updatedBook.AffectedBranches == nil {
		t.Fatalf("unexpected update book result: %+v", updatedBook)
	}
	_, err = service.UpdateBook(ctx, book.ID, app.BookEdit{
		Title:            "Stale edit",
		ExpectedRevision: 1,
	})
	requireMaintenanceConflict(t, err, 2, nil)

	eventA := appendMaintenanceEvent(t, ctx, service, book.ID, baseline.ID, "maintenance-a", 2, nil, app.EventInput{
		Title:       "A",
		Body:        "Original A",
		DisplayTime: "1900",
		Sources: []app.Source{{
			Label: "Old source",
			URL:   "https://example.test/old",
		}},
	})
	childOne, err := service.Fork(ctx, book.ID, baseline.ID, app.ForkInput{
		Name:       "Child one",
		Hypothesis: "First continuation",
		EventID:    eventA.Event.ID,
	})
	if err != nil {
		t.Fatal(err)
	}
	eventB := appendMaintenanceEvent(t, ctx, service, book.ID, childOne.ID, "maintenance-b", 2, &eventA.Event.ID, app.EventInput{
		Title: "B",
		Body:  "Child one body",
	})

	preview, err := service.UpdateEvent(ctx, book.ID, baseline.ID, eventA.Event.ID, app.EventEdit{
		Event: app.EventInput{
			Title: "A revised",
			Body:  "Revised A",
		},
		ExpectedRevision: 2,
		ExpectedHeadID:   &eventA.Event.ID,
	})
	if err != nil {
		t.Fatal(err)
	}
	if !preview.ConfirmationRequired ||
		preview.Revision != 2 ||
		preview.AffectedBranches == nil ||
		len(preview.AffectedBranches) != 2 {
		t.Fatalf("unexpected shared event preview: %+v", preview)
	}
	requireMaintenanceBranchIDs(t, preview.AffectedBranches, baseline.ID, childOne.ID)
	requireMaintenanceEvent(t, ctx, service, book.ID, baseline.ID, eventA.Event.ID, "Original A")

	childTwo, err := service.Fork(ctx, book.ID, baseline.ID, app.ForkInput{
		Name:       "Child two",
		Hypothesis: "Second continuation",
		EventID:    eventA.Event.ID,
	})
	if err != nil {
		t.Fatal(err)
	}
	staleConfirmation, err := service.UpdateEvent(ctx, book.ID, baseline.ID, eventA.Event.ID, app.EventEdit{
		Event: app.EventInput{
			Title: "A revised",
			Body:  "Revised A",
		},
		ExpectedRevision:   2,
		ExpectedHeadID:     &eventA.Event.ID,
		ConfirmedBranchIDs: []string{childOne.ID, baseline.ID},
	})
	if err != nil {
		t.Fatal(err)
	}
	if !staleConfirmation.ConfirmationRequired ||
		len(staleConfirmation.AffectedBranches) != 3 {
		t.Fatalf("unexpected changed impact preview: %+v", staleConfirmation)
	}
	requireMaintenanceBranchIDs(
		t,
		staleConfirmation.AffectedBranches,
		baseline.ID,
		childOne.ID,
		childTwo.ID,
	)
	requireMaintenanceEvent(t, ctx, service, book.ID, baseline.ID, eventA.Event.ID, "Original A")

	eventUpdate, err := service.UpdateEvent(ctx, book.ID, baseline.ID, eventA.Event.ID, app.EventEdit{
		Event: app.EventInput{
			Title:       "  A revised  ",
			Body:        "Revised A body",
			DisplayTime: " 1901 ",
			Sources: []app.Source{{
				Label: "  New source  ",
				URL:   " https://example.test/new ",
			}},
		},
		ExpectedRevision:   2,
		ExpectedHeadID:     &eventA.Event.ID,
		ConfirmedBranchIDs: []string{childTwo.ID, baseline.ID, childOne.ID},
	})
	if err != nil {
		t.Fatal(err)
	}
	if eventUpdate.Revision != 3 ||
		eventUpdate.ConfirmationRequired ||
		len(eventUpdate.AffectedBranches) != 3 {
		t.Fatalf("unexpected event update result: %+v", eventUpdate)
	}

	graph, err := service.ReadGraph(ctx, book.ID)
	if err != nil {
		t.Fatal(err)
	}
	revisedA := findMaintenanceEvent(t, graph.Events, eventA.Event.ID)
	if revisedA.Title != "A revised" ||
		revisedA.Body != "Revised A body" ||
		revisedA.DisplayTime != "1901" ||
		revisedA.BranchID != baseline.ID ||
		revisedA.PredecessorID != nil ||
		revisedA.Kind != "baseline" ||
		!reflect.DeepEqual(revisedA.Sources, []app.Source{{
			Label: "New source",
			URL:   "https://example.test/new",
		}}) {
		t.Fatalf("revised event = %+v", revisedA)
	}
	for _, branch := range []app.Branch{baseline, childOne, childTwo} {
		requireMaintenanceEvent(t, ctx, service, book.ID, branch.ID, eventA.Event.ID, "Revised A body")
	}

	baselineEdit, err := service.UpdateBranch(ctx, book.ID, baseline.ID, app.BranchEdit{
		Name:             "  Baseline renamed  ",
		ExpectedRevision: 3,
		ExpectedHeadID:   &eventA.Event.ID,
	})
	if err != nil {
		t.Fatal(err)
	}
	if baselineEdit.Revision != 4 ||
		len(baselineEdit.AffectedBranches) != 1 ||
		baselineEdit.AffectedBranches[0].Name != "Baseline renamed" {
		t.Fatalf("unexpected baseline edit: %+v", baselineEdit)
	}
	_, err = service.UpdateBranch(ctx, book.ID, baseline.ID, app.BranchEdit{
		Name:             "Baseline renamed",
		Hypothesis:       "Baseline cannot carry this",
		ExpectedRevision: 4,
		ExpectedHeadID:   &eventA.Event.ID,
	})
	if !errors.Is(err, app.ErrInvalid) {
		t.Fatalf("baseline hypothesis error = %v, want ErrInvalid", err)
	}

	childEdit, err := service.UpdateBranch(ctx, book.ID, childOne.ID, app.BranchEdit{
		Name:             "  Child one revised  ",
		Hypothesis:       "  Revised continuation  ",
		ExpectedRevision: 4,
		ExpectedHeadID:   &eventB.Event.ID,
	})
	if err != nil {
		t.Fatal(err)
	}
	if childEdit.Revision != 5 ||
		len(childEdit.AffectedBranches) != 1 ||
		childEdit.AffectedBranches[0].Name != "Child one revised" ||
		childEdit.AffectedBranches[0].Hypothesis != "Revised continuation" {
		t.Fatalf("unexpected child edit: %+v", childEdit)
	}

	eventC := appendMaintenanceEvent(t, ctx, service, book.ID, childOne.ID, "maintenance-c", 5, &eventB.Event.ID, app.EventInput{
		Title: "C",
		Body:  "Child one continued",
	})
	_, err = service.UpdateBranch(ctx, book.ID, childOne.ID, app.BranchEdit{
		Name:             "Stale child edit",
		Hypothesis:       "stale",
		ExpectedRevision: 5,
		ExpectedHeadID:   &eventB.Event.ID,
	})
	requireMaintenanceConflict(t, err, 5, &eventC.Event.ID)

	_, err = service.UpdateEvent(ctx, book.ID, baseline.ID, eventA.Event.ID, app.EventEdit{
		Event: app.EventInput{
			Title: "Stale event edit",
			Body:  "stale",
		},
		ExpectedRevision:   2,
		ExpectedHeadID:     &eventA.Event.ID,
		ConfirmedBranchIDs: []string{baseline.ID, childOne.ID, childTwo.ID},
	})
	requireMaintenanceConflict(t, err, 5, &eventA.Event.ID)

	stored, err := service.GetBook(ctx, book.ID)
	if err != nil {
		t.Fatal(err)
	}
	if stored.Revision != 5 || stored.Title != "Maintenance revisions updated" {
		t.Fatalf("stored book = %+v", stored)
	}
}

func TestMaintenancePostgresDeleteBranchAndBook(t *testing.T) {
	ctx, db, service := openMaintenancePostgres(t)

	book, baseline := createMaintenanceBook(t, ctx, service, "Maintenance deletion")
	eventA := appendMaintenanceEvent(t, ctx, service, book.ID, baseline.ID, "delete-a", 1, nil, app.EventInput{
		Title: "A",
		Body:  "Baseline A",
	})
	child, err := service.Fork(ctx, book.ID, baseline.ID, app.ForkInput{
		Name:       "Delete me",
		Hypothesis: "Temporary branch",
		EventID:    eventA.Event.ID,
	})
	if err != nil {
		t.Fatal(err)
	}
	eventB := appendMaintenanceEvent(t, ctx, service, book.ID, child.ID, "delete-b", 1, &eventA.Event.ID, app.EventInput{
		Title: "B",
		Body:  "Child B",
		Sources: []app.Source{{
			Label: "Child source",
			URL:   "https://example.test/child",
		}},
	})
	batch, err := service.AppendBatch(ctx, book.ID, child.ID, app.BatchInput{
		ExpectedRevision: 1,
		OperationID:      "delete-cd",
		ExpectedHeadID:   &eventB.Event.ID,
		Events: []app.BatchEvent{
			{Key: "c", EventInput: app.EventInput{Title: "C", Body: "Child C"}},
			{Key: "d", EventInput: app.EventInput{Title: "D", Body: "Child D"}},
		},
		Causality: []app.CausalInput{
			{
				Source:      app.EventRef{EventID: eventB.Event.ID},
				TargetKey:   "c",
				Explanation: "B leads to C",
			},
			{
				Source:      app.EventRef{Key: "c"},
				TargetKey:   "d",
				Explanation: "C leads to D",
			},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	grandchild, err := service.Fork(ctx, book.ID, child.ID, app.ForkInput{
		Name:       "Grandchild",
		Hypothesis: "Dependent branch",
		EventID:    batch.HeadEventID,
	})
	if err != nil {
		t.Fatal(err)
	}

	_, err = service.DeleteBranch(ctx, book.ID, baseline.ID, app.DeleteInput{
		Confirm:          true,
		ExpectedRevision: 1,
		ExpectedHeadID:   &eventA.Event.ID,
	})
	if !errors.Is(err, app.ErrInvalid) {
		t.Fatalf("baseline delete error = %v, want ErrInvalid", err)
	}
	_, err = service.DeleteBranch(ctx, book.ID, child.ID, app.DeleteInput{
		Confirm:          false,
		ExpectedRevision: 1,
		ExpectedHeadID:   &batch.HeadEventID,
	})
	if !errors.Is(err, app.ErrInvalid) {
		t.Fatalf("unconfirmed branch delete error = %v, want ErrInvalid", err)
	}
	_, err = service.DeleteBranch(ctx, book.ID, child.ID, app.DeleteInput{
		Confirm:          true,
		ExpectedRevision: 1,
		ExpectedHeadID:   &batch.HeadEventID,
	})
	requireMaintenanceConflict(t, err, 1, &batch.HeadEventID)
	if !strings.Contains(err.Error(), "dependent child branches") {
		t.Fatalf("dependency conflict message = %q", err)
	}
	childHistory, err := service.ReadBranch(ctx, book.ID, child.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(childHistory.Events) != 4 ||
		childHistory.Branch.HeadEventID == nil ||
		*childHistory.Branch.HeadEventID != batch.HeadEventID ||
		len(childHistory.Causality) != 2 {
		t.Fatalf("rejected delete changed child history: %+v", childHistory)
	}
	requireMaintenanceLatestAppend(t, ctx, service, book.ID, &app.LatestAppend{
		BranchID:   child.ID,
		BranchName: child.Name,
		EventID:    batch.HeadEventID,
		EventTitle: batch.Events[len(batch.Events)-1].Title,
	})

	grandchildDelete, err := service.DeleteBranch(ctx, book.ID, grandchild.ID, app.DeleteInput{
		Confirm:          true,
		ExpectedRevision: 1,
		ExpectedHeadID:   &batch.HeadEventID,
	})
	if err != nil {
		t.Fatal(err)
	}
	if grandchildDelete.Revision != 2 || grandchildDelete.AffectedBranches == nil {
		t.Fatalf("unexpected grandchild delete: %+v", grandchildDelete)
	}
	requireMaintenanceLatestAppend(t, ctx, service, book.ID, &app.LatestAppend{
		BranchID:   child.ID,
		BranchName: child.Name,
		EventID:    batch.HeadEventID,
		EventTitle: batch.Events[len(batch.Events)-1].Title,
	})

	childDelete, err := service.DeleteBranch(ctx, book.ID, child.ID, app.DeleteInput{
		Confirm:          true,
		ExpectedRevision: 2,
		ExpectedHeadID:   &batch.HeadEventID,
	})
	if err != nil {
		t.Fatal(err)
	}
	if childDelete.Revision != 3 || childDelete.AffectedBranches == nil {
		t.Fatalf("unexpected child delete: %+v", childDelete)
	}
	requireMaintenanceLatestAppend(t, ctx, service, book.ID, nil)
	requireMaintenanceRowCount(t, ctx, db, "SELECT count(*) FROM branches WHERE id = $1", child.ID, 0)
	requireMaintenanceRowCount(t, ctx, db, "SELECT count(*) FROM branches WHERE id = $1", grandchild.ID, 0)
	for _, eventID := range []string{eventB.Event.ID, batch.Events[0].ID, batch.Events[1].ID} {
		requireMaintenanceRowCount(t, ctx, db, "SELECT count(*) FROM events WHERE id = $1", eventID, 0)
		requireMaintenanceRowCount(t, ctx, db, "SELECT count(*) FROM event_sources WHERE event_id = $1", eventID, 0)
		requireMaintenanceRowCount(
			t,
			ctx,
			db,
			"SELECT count(*) FROM causal_edges WHERE source_event_id = $1 OR target_event_id = $1",
			eventID,
			0,
		)
	}
	requireMaintenanceRowCount(t, ctx, db, "SELECT count(*) FROM append_operations WHERE branch_id = $1", child.ID, 0)

	baselineHistory, err := service.ReadBranch(ctx, book.ID, baseline.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got, want := maintenanceEventIDs(baselineHistory.Events), []string{eventA.Event.ID}; !reflect.DeepEqual(got, want) {
		t.Fatalf("baseline history = %v, want %v", got, want)
	}
	stored, err := service.GetBook(ctx, book.ID)
	if err != nil {
		t.Fatal(err)
	}
	if stored.Revision != 3 {
		t.Fatalf("book revision = %d, want 3", stored.Revision)
	}

	deleteBookBook, deleteBookBaseline := createMaintenanceBook(t, ctx, service, "Delete whole book")
	deleteBookA := appendMaintenanceEvent(t, ctx, service, deleteBookBook.ID, deleteBookBaseline.ID, "book-delete-a", 1, nil, app.EventInput{
		Title: "Book A",
		Body:  "Book A body",
	})
	deleteBookChild, err := service.Fork(ctx, deleteBookBook.ID, deleteBookBaseline.ID, app.ForkInput{
		Name:       "Book child",
		Hypothesis: "Book child hypothesis",
		EventID:    deleteBookA.Event.ID,
	})
	if err != nil {
		t.Fatal(err)
	}
	deleteBookBatch, err := service.AppendBatch(ctx, deleteBookBook.ID, deleteBookChild.ID, app.BatchInput{
		ExpectedRevision: 1,
		OperationID:      "book-delete-b",
		ExpectedHeadID:   &deleteBookA.Event.ID,
		Events: []app.BatchEvent{{
			Key: "b",
			EventInput: app.EventInput{
				Title: "Book B",
				Body:  "Book B body",
				Sources: []app.Source{{
					Label: "Book source",
					URL:   "https://example.test/book",
				}},
			},
		}},
		Causality: []app.CausalInput{{
			Source:      app.EventRef{EventID: deleteBookA.Event.ID},
			TargetKey:   "b",
			Explanation: "Book A led to Book B",
		}},
	})
	if err != nil {
		t.Fatal(err)
	}
	storedDeleteBook, err := service.GetBook(ctx, deleteBookBook.ID)
	if err != nil {
		t.Fatal(err)
	}
	_, err = service.DeleteBook(ctx, deleteBookBook.ID, app.DeleteInput{
		Confirm:               false,
		ExpectedRevision:      1,
		ExpectedChangeVersion: storedDeleteBook.ChangeVersion,
	})
	if !errors.Is(err, app.ErrInvalid) {
		t.Fatalf("unconfirmed book delete error = %v, want ErrInvalid", err)
	}
	_, err = service.DeleteBook(ctx, deleteBookBook.ID, app.DeleteInput{
		Confirm:               true,
		ExpectedRevision:      2,
		ExpectedChangeVersion: storedDeleteBook.ChangeVersion,
	})
	requireMaintenanceConflict(t, err, 1, nil)
	_, err = service.DeleteBook(ctx, deleteBookBook.ID, app.DeleteInput{
		Confirm:               true,
		ExpectedRevision:      1,
		ExpectedChangeVersion: 1,
	})
	requireMaintenanceConflict(t, err, 1, nil)

	bookDelete, err := service.DeleteBook(ctx, deleteBookBook.ID, app.DeleteInput{
		Confirm:               true,
		ExpectedRevision:      storedDeleteBook.Revision,
		ExpectedChangeVersion: storedDeleteBook.ChangeVersion,
	})
	if err != nil {
		t.Fatal(err)
	}
	if bookDelete.Revision != 1 || bookDelete.AffectedBranches == nil {
		t.Fatalf("unexpected book delete: %+v", bookDelete)
	}
	requireMaintenanceRowCount(t, ctx, db, "SELECT count(*) FROM books WHERE id = $1", deleteBookBook.ID, 0)
	requireMaintenanceRowCount(t, ctx, db, "SELECT count(*) FROM branches WHERE book_id = $1", deleteBookBook.ID, 0)
	for _, branchID := range []string{deleteBookBaseline.ID, deleteBookChild.ID} {
		requireMaintenanceRowCount(t, ctx, db, "SELECT count(*) FROM append_operations WHERE branch_id = $1", branchID, 0)
	}
	for _, eventID := range []string{deleteBookA.Event.ID, deleteBookBatch.HeadEventID} {
		requireMaintenanceRowCount(t, ctx, db, "SELECT count(*) FROM events WHERE id = $1", eventID, 0)
		requireMaintenanceRowCount(t, ctx, db, "SELECT count(*) FROM event_sources WHERE event_id = $1", eventID, 0)
		requireMaintenanceRowCount(
			t,
			ctx,
			db,
			"SELECT count(*) FROM causal_edges WHERE source_event_id = $1 OR target_event_id = $1",
			eventID,
			0,
		)
	}
}

func TestMaintenancePostgresConcurrentRevision(t *testing.T) {
	ctx, _, service := openMaintenancePostgres(t)
	book, _ := createMaintenanceBook(t, ctx, service, "Concurrent maintenance")

	type outcome struct {
		result app.MutationResult
		err    error
	}
	start := make(chan struct{})
	outcomes := make(chan outcome, 2)
	for _, title := range []string{"Concurrent A", "Concurrent B"} {
		go func() {
			<-start
			result, err := service.UpdateBook(ctx, book.ID, app.BookEdit{
				Title:            title,
				ExpectedRevision: 1,
			})
			outcomes <- outcome{result: result, err: err}
		}()
	}
	close(start)

	var successes, conflicts int
	for range 2 {
		outcome := <-outcomes
		switch {
		case outcome.err == nil:
			successes++
			if outcome.result.Revision != 2 {
				t.Fatalf("concurrent success revision = %d, want 2", outcome.result.Revision)
			}
		case errors.As(outcome.err, new(*app.ConflictError)):
			conflicts++
			requireMaintenanceConflict(t, outcome.err, 2, nil)
		default:
			t.Fatalf("concurrent update error = %v", outcome.err)
		}
	}
	if successes != 1 || conflicts != 1 {
		t.Fatalf("concurrent results: successes=%d conflicts=%d", successes, conflicts)
	}

	stored, err := service.GetBook(ctx, book.ID)
	if err != nil {
		t.Fatal(err)
	}
	if stored.Revision != 2 || (stored.Title != "Concurrent A" && stored.Title != "Concurrent B") {
		t.Fatalf("concurrent book = %+v", stored)
	}
}

func TestMaintenancePostgresReviewRegressions(t *testing.T) {
	ctx, db, service := openMaintenancePostgres(t)
	book, baseline := createMaintenanceBook(t, ctx, service, "Review regression book")

	appendIn := app.AppendInput{
		ExpectedRevision: 1,
		OperationID:      "op-legacy-1",
		ExpectedHeadID:   nil,
		Event: app.EventInput{
			Title: "Initial title",
			Body:  "Initial body",
		},
	}
	appended, err := service.Append(ctx, book.ID, baseline.ID, appendIn)
	if err != nil {
		t.Fatal(err)
	}

	child, err := service.Fork(ctx, book.ID, baseline.ID, app.ForkInput{
		Name:       "Child branch",
		Hypothesis: "Initial hypothesis",
		EventID:    appended.Event.ID,
	})
	if err != nil {
		t.Fatal(err)
	}

	// P2-02: child branch cannot be updated with an empty hypothesis.
	if _, err := service.UpdateBranch(ctx, book.ID, child.ID, app.BranchEdit{
		Name:             "Child branch",
		Hypothesis:       "   ",
		ExpectedRevision: 1,
		ExpectedHeadID:   &appended.Event.ID,
	}); !errors.Is(err, app.ErrInvalid) {
		t.Fatalf("UpdateBranch empty hypothesis error = %v, want ErrInvalid", err)
	}

	// P2-03: legacy append_operations row with result IS NULL must not replay edited content.
	if _, err := db.ExecContext(ctx, `
		UPDATE append_operations
		SET result = NULL
		WHERE branch_id = $1 AND operation_id = $2
	`, baseline.ID, "op-legacy-1"); err != nil {
		t.Fatal(err)
	}
	if _, err := service.UpdateEvent(ctx, book.ID, baseline.ID, appended.Event.ID, app.EventEdit{
		Event: app.EventInput{
			Title:   "Edited title",
			Body:    "Edited body",
			Sources: []app.Source{},
		},
		ExpectedRevision:   1,
		ExpectedHeadID:     &appended.Event.ID,
		ConfirmedBranchIDs: []string{baseline.ID, child.ID},
	}); err != nil {
		t.Fatal(err)
	}
	_, replayErr := service.Append(ctx, book.ID, baseline.ID, appendIn)
	requireMaintenanceConflict(t, replayErr, 2, &appended.Event.ID)

	// P2-04: ListBranches on deleted book returns ErrNotFound.
	storedAfterEdit, err := service.GetBook(ctx, book.ID)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := service.DeleteBook(ctx, book.ID, app.DeleteInput{
		Confirm:               true,
		ExpectedRevision:      storedAfterEdit.Revision,
		ExpectedChangeVersion: storedAfterEdit.ChangeVersion,
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := service.ListBranches(ctx, book.ID); !errors.Is(err, app.ErrNotFound) {
		t.Fatalf("ListBranches after delete error = %v, want ErrNotFound", err)
	}
}

func openMaintenancePostgres(t *testing.T) (context.Context, *sql.DB, *app.Service) {
	t.Helper()
	dsn := os.Getenv("REGYRE_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("REGYRE_TEST_DATABASE_URL is not set")
	}

	db, err := sql.Open("pgx", dsn)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := db.Close(); err != nil {
			t.Errorf("close database: %v", err)
		}
	})

	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	t.Cleanup(cancel)
	if err := postgres.Migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	return ctx, db, app.New(postgres.NewStore(db))
}

func createMaintenanceBook(
	t *testing.T,
	ctx context.Context,
	service *app.Service,
	title string,
) (app.Book, app.Branch) {
	t.Helper()
	book, err := service.CreateBook(ctx, title, "")
	if err != nil {
		t.Fatal(err)
	}
	branches, err := service.ListBranches(ctx, book.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(branches) != 1 || !branches[0].Baseline {
		t.Fatalf("baseline branches = %+v", branches)
	}
	return book, branches[0]
}

func appendMaintenanceEvent(
	t *testing.T,
	ctx context.Context,
	service *app.Service,
	bookID, branchID, operationID string,
	expectedRevision int64,
	expectedHeadID *string,
	input app.EventInput,
) app.AppendResult {
	t.Helper()
	result, err := service.Append(ctx, bookID, branchID, app.AppendInput{
		ExpectedRevision: expectedRevision,
		OperationID:      operationID,
		ExpectedHeadID:   expectedHeadID,
		Event:            input,
	})
	if err != nil {
		t.Fatal(err)
	}
	return result
}

func requireMaintenanceConflict(
	t *testing.T,
	err error,
	currentRevision int64,
	currentHeadID *string,
) {
	t.Helper()
	var conflict *app.ConflictError
	if !errors.As(err, &conflict) {
		t.Fatalf("error = %v, want ConflictError", err)
	}
	if conflict.CurrentRevision != currentRevision ||
		!optionalMaintenanceStringEqual(conflict.CurrentHeadID, currentHeadID) {
		t.Fatalf(
			"conflict = %+v, want revision %d and head %v",
			conflict,
			currentRevision,
			currentHeadID,
		)
	}
}

func requireMaintenanceEvent(
	t *testing.T,
	ctx context.Context,
	service *app.Service,
	bookID, branchID, eventID, body string,
) {
	t.Helper()
	history, err := service.ReadBranch(ctx, bookID, branchID)
	if err != nil {
		t.Fatal(err)
	}
	event := findMaintenanceEvent(t, history.Events, eventID)
	if event.Body != body {
		t.Fatalf("event %s body = %q, want %q", eventID, event.Body, body)
	}
}

func requireMaintenanceBranchIDs(t *testing.T, branches []app.Branch, want ...string) {
	t.Helper()
	got := make([]string, len(branches))
	for index, branch := range branches {
		got[index] = branch.ID
	}
	if !sameMaintenanceStrings(got, want) {
		t.Fatalf("branch IDs = %v, want %v", got, want)
	}
}

func findMaintenanceEvent(t *testing.T, events []app.Event, eventID string) app.Event {
	t.Helper()
	for _, event := range events {
		if event.ID == eventID {
			return event
		}
	}
	t.Fatalf("event %s not found in %+v", eventID, events)
	return app.Event{}
}

func requireMaintenanceLatestAppend(
	t *testing.T,
	ctx context.Context,
	service *app.Service,
	bookID string,
	want *app.LatestAppend,
) {
	t.Helper()
	book, err := service.GetBook(ctx, bookID)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(book.LatestAppend, want) {
		t.Fatalf("latest append = %+v, want %+v", book.LatestAppend, want)
	}
}

func requireMaintenanceRowCount(
	t *testing.T,
	ctx context.Context,
	db *sql.DB,
	query string,
	arg any,
	want int,
) {
	t.Helper()
	var got int
	if err := db.QueryRowContext(ctx, query, arg).Scan(&got); err != nil {
		t.Fatal(err)
	}
	if got != want {
		t.Fatalf("row count = %d, want %d for %s", got, want, query)
	}
}

func maintenanceEventIDs(events []app.Event) []string {
	ids := make([]string, len(events))
	for index, event := range events {
		ids[index] = event.ID
	}
	return ids
}

func optionalMaintenanceStringEqual(left, right *string) bool {
	if left == nil || right == nil {
		return left == nil && right == nil
	}
	return *left == *right
}

func sameMaintenanceStrings(left, right []string) bool {
	leftSet := make(map[string]struct{}, len(left))
	rightSet := make(map[string]struct{}, len(right))
	for _, value := range left {
		leftSet[value] = struct{}{}
	}
	for _, value := range right {
		rightSet[value] = struct{}{}
	}
	return reflect.DeepEqual(leftSet, rightSet)
}
