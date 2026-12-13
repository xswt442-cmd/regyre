package app_test

import (
	"context"
	"database/sql"
	"errors"
	"os"
	"reflect"
	"testing"
	"time"

	_ "github.com/jackc/pgx/v5/stdlib"
	"github.com/xswt442-cmd/regyre/internal/app"
	"github.com/xswt442-cmd/regyre/internal/store/postgres"
)

func TestReadContextPostgresPagination(t *testing.T) {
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
	if err := postgres.Migrate(ctx, db); err != nil {
		t.Fatal(err)
	}

	service := app.New(postgres.NewStore(db))
	book, err := service.CreateBook(ctx, "P3 context pagination", "")
	if err != nil {
		t.Fatal(err)
	}
	branches, err := service.ListBranches(ctx, book.ID)
	if err != nil {
		t.Fatal(err)
	}
	baseline := branches[0]

	eventA := appendEvent(t, ctx, service, book.ID, baseline.ID, "context-a", nil, "A")
	eventB := appendEvent(t, ctx, service, book.ID, baseline.ID, "context-b", &eventA.Event.ID, "B")
	eventC := appendEvent(t, ctx, service, book.ID, baseline.ID, "context-c", &eventB.Event.ID, "C")

	child, err := service.Fork(ctx, book.ID, baseline.ID, app.ForkInput{
		Name:       "Delayed extension",
		Hypothesis: "What if the extension were delayed?",
		EventID:    eventB.Event.ID,
	})
	if err != nil {
		t.Fatal(err)
	}
	if child.ParentBranchID == nil ||
		*child.ParentBranchID != baseline.ID ||
		child.ForkEventID == nil ||
		*child.ForkEventID != eventB.Event.ID ||
		child.Hypothesis != "What if the extension were delayed?" {
		t.Fatalf("fork metadata = %+v", child)
	}
	eventD := appendEvent(t, ctx, service, book.ID, child.ID, "context-d", &eventB.Event.ID, "D")
	eventE := appendEvent(t, ctx, service, book.ID, child.ID, "context-e", &eventD.Event.ID, "E")
	eventF := appendEvent(t, ctx, service, book.ID, baseline.ID, "context-f", &eventC.Event.ID, "F")

	history, err := service.ReadBranch(ctx, book.ID, child.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got, want := eventIDs(history.Events), []string{
		eventA.Event.ID,
		eventB.Event.ID,
		eventD.Event.ID,
		eventE.Event.ID,
	}; !reflect.DeepEqual(got, want) {
		t.Fatalf("fork history IDs = %v, want %v", got, want)
	}

	snapshotHeadID := eventE.Event.ID
	firstPage, err := service.ReadContext(ctx, book.ID, child.ID, app.ContextInput{
		SnapshotHeadID: &snapshotHeadID,
		Limit:          2,
	})
	if err != nil {
		t.Fatal(err)
	}
	if got, want := eventIDs(firstPage.Events), []string{
		eventA.Event.ID,
		eventB.Event.ID,
	}; !reflect.DeepEqual(got, want) {
		t.Fatalf("first page IDs = %v, want %v", got, want)
	}
	if firstPage.NextAfterEventID == nil || *firstPage.NextAfterEventID != eventB.Event.ID {
		t.Fatalf("first page next cursor = %v, want %s", firstPage.NextAfterEventID, eventB.Event.ID)
	}
	if firstPage.Branch.HeadEventID == nil || *firstPage.Branch.HeadEventID != snapshotHeadID {
		t.Fatalf("first page branch head = %v, want %s", firstPage.Branch.HeadEventID, snapshotHeadID)
	}
	if len(firstPage.Lineage) == 0 ||
		firstPage.Lineage[len(firstPage.Lineage)-1].HeadEventID == nil ||
		*firstPage.Lineage[len(firstPage.Lineage)-1].HeadEventID != snapshotHeadID {
		t.Fatalf("first page lineage = %+v, want current entry pinned to %s", firstPage.Lineage, snapshotHeadID)
	}
	if len(firstPage.Lineage) != 2 ||
		firstPage.Lineage[0].ID != baseline.ID ||
		firstPage.Lineage[1].ID != child.ID {
		t.Fatalf("first page lineage IDs = %+v, want [%s %s]", firstPage.Lineage, baseline.ID, child.ID)
	}

	secondPage, err := service.ReadContext(ctx, book.ID, child.ID, app.ContextInput{
		SnapshotHeadID:   &snapshotHeadID,
		ExpectedRevision: firstPage.Revision,
		AfterEventID:     eventB.Event.ID,
		Limit:            2,
	})
	if err != nil {
		t.Fatal(err)
	}
	if got, want := eventIDs(secondPage.Events), []string{
		eventD.Event.ID,
		eventE.Event.ID,
	}; !reflect.DeepEqual(got, want) {
		t.Fatalf("second page IDs = %v, want %v", got, want)
	}
	if secondPage.NextAfterEventID != nil {
		t.Fatalf("second page next cursor = %v, want nil", secondPage.NextAfterEventID)
	}

	appendEvent(t, ctx, service, book.ID, child.ID, "context-g", &eventE.Event.ID, "G")
	pinned, err := service.ReadContext(ctx, book.ID, child.ID, app.ContextInput{
		SnapshotHeadID:   &snapshotHeadID,
		ExpectedRevision: firstPage.Revision,
		AfterEventID:     eventB.Event.ID,
		Limit:            2,
	})
	if err != nil {
		t.Fatal(err)
	}
	if got, want := eventIDs(pinned.Events), []string{
		eventD.Event.ID,
		eventE.Event.ID,
	}; !reflect.DeepEqual(got, want) {
		t.Fatalf("pinned page IDs = %v, want %v", got, want)
	}
	if pinned.Branch.HeadEventID == nil || *pinned.Branch.HeadEventID != snapshotHeadID {
		t.Fatalf("pinned branch head = %v, want %s", pinned.Branch.HeadEventID, snapshotHeadID)
	}
	if len(pinned.Lineage) == 0 ||
		pinned.Lineage[len(pinned.Lineage)-1].HeadEventID == nil ||
		*pinned.Lineage[len(pinned.Lineage)-1].HeadEventID != snapshotHeadID {
		t.Fatalf("pinned lineage = %+v, want current entry pinned to %s", pinned.Lineage, snapshotHeadID)
	}

	_, err = service.ReadContext(ctx, book.ID, child.ID, app.ContextInput{
		ExpectedRevision: firstPage.Revision,
		AfterEventID:     eventB.Event.ID,
		Limit:            2,
	})
	if !errors.Is(err, app.ErrInvalid) {
		t.Fatalf("cursor without snapshot error = %v, want ErrInvalid", err)
	}

	_, err = service.ReadContext(ctx, book.ID, child.ID, app.ContextInput{
		SnapshotHeadID: &eventF.Event.ID,
		Limit:          2,
	})
	if !errors.Is(err, app.ErrOutsideHistory) {
		t.Fatalf("parent-only snapshot error = %v, want ErrOutsideHistory", err)
	}

	_, err = service.Fork(ctx, book.ID, child.ID, app.ForkInput{
		Name:       "Invalid sibling fork",
		Hypothesis: "The parent-only event is not visible here",
		EventID:    eventF.Event.ID,
	})
	if !errors.Is(err, app.ErrOutsideHistory) {
		t.Fatalf("sibling fork error = %v, want ErrOutsideHistory", err)
	}

	// Two editors read the same revision and the same branch head.
	current, err := service.ReadBranch(ctx, book.ID, child.ID)
	if err != nil {
		t.Fatal(err)
	}
	results := make(chan error, 2)
	for _, hypothesis := range []string{"Route A", "Route B"} {
		go func() {
			_, err := service.UpdateBranch(ctx, book.ID, child.ID, app.BranchEdit{
				Name: child.Name, Hypothesis: hypothesis,
				ExpectedRevision: current.Revision, ExpectedHeadID: current.Branch.HeadEventID,
			})
			results <- err
		}()
	}
	successes := 0
	for range 2 {
		var conflict *app.ConflictError
		if err := <-results; err == nil {
			successes++
		} else if !errors.As(err, &conflict) || conflict.CurrentRevision != current.Revision+1 {
			t.Fatalf("unexpected concurrent edit result: %v", err)
		}
	}
	if successes != 1 {
		t.Fatalf("concurrent edits committed %d times", successes)
	}
	page := app.ContextInput{SnapshotHeadID: &snapshotHeadID, AfterEventID: eventB.Event.ID}
	if _, err := service.ReadContext(ctx, book.ID, child.ID, page); !errors.Is(err, app.ErrInvalid) {
		t.Fatalf("unversioned cursor: %v", err)
	}
	page.ExpectedRevision = firstPage.Revision
	var conflict *app.ConflictError
	if _, err := service.ReadContext(ctx, book.ID, child.ID, page); !errors.As(err, &conflict) {
		t.Fatalf("stale page: %v", err)
	}
	if conflict.CurrentRevision != current.Revision+1 || !reflect.DeepEqual(conflict.CurrentHeadID, current.Branch.HeadEventID) {
		t.Fatalf("stale cursor conflict: %+v", conflict)
	}
}

func appendEvent(
	t *testing.T,
	ctx context.Context,
	service *app.Service,
	bookID, branchID, operationID string,
	expectedHeadID *string,
	title string,
) app.AppendResult {
	t.Helper()
	result, err := service.Append(ctx, bookID, branchID, app.AppendInput{
		ExpectedRevision: 1,
		OperationID:      operationID,
		ExpectedHeadID:   expectedHeadID,
		Event: app.EventInput{
			Title: title,
			Body:  title + " body",
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	return result
}

func eventIDs(events []app.Event) []string {
	ids := make([]string, len(events))
	for index, event := range events {
		ids[index] = event.ID
	}
	return ids
}
