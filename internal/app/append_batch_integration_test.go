package app_test

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"os"
	"reflect"
	"testing"
	"time"

	_ "github.com/jackc/pgx/v5/stdlib"
	"github.com/xswt442-cmd/regyre/internal/app"
	"github.com/xswt442-cmd/regyre/internal/store/postgres"
)

func TestAppendBatchPostgresLifecycle(t *testing.T) {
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
	book, err := service.CreateBook(ctx, "P3 append batch", "")
	if err != nil {
		t.Fatal(err)
	}
	requireLatestAppend(t, service, ctx, book.ID, nil)
	branches, err := service.ListBranches(ctx, book.ID)
	if err != nil {
		t.Fatal(err)
	}
	baseline := branches[0]

	first, err := service.Append(ctx, book.ID, baseline.ID, app.AppendInput{
		ExpectedRevision: 1,
		OperationID:      "batch-integration-first",
		Event:            app.EventInput{Title: "A", Body: "Project established"},
	})
	if err != nil {
		t.Fatal(err)
	}
	requireLatestAppend(t, service, ctx, book.ID, &app.LatestAppend{
		BranchID:   baseline.ID,
		BranchName: baseline.Name,
		EventID:    first.Event.ID,
		EventTitle: first.Event.Title,
	})
	second, err := service.Append(ctx, book.ID, baseline.ID, app.AppendInput{
		ExpectedRevision: 1,
		OperationID:      "batch-integration-second",
		ExpectedHeadID:   &first.Event.ID,
		Event:            app.EventInput{Title: "B", Body: "Extension considered"},
	})
	if err != nil {
		t.Fatal(err)
	}
	requireLatestAppend(t, service, ctx, book.ID, &app.LatestAppend{
		BranchID:   baseline.ID,
		BranchName: baseline.Name,
		EventID:    second.Event.ID,
		EventTitle: second.Event.Title,
	})

	batchInput := app.BatchInput{
		ExpectedRevision: 1,
		OperationID:      "batch-integration-events",
		ExpectedHeadID:   &second.Event.ID,
		Events: []app.BatchEvent{
			{Key: "c", EventInput: app.EventInput{Title: "C", Body: "Interface published"}},
			{Key: "d", EventInput: app.EventInput{Title: "D", Body: "Extension adopted"}},
		},
		Causality: []app.CausalInput{
			{
				Source:      app.EventRef{EventID: first.Event.ID},
				TargetKey:   "c",
				Explanation: "The project premise shaped the interface",
			},
			{
				Source:      app.EventRef{Key: "c"},
				TargetKey:   "d",
				Explanation: "The interface enabled the extension",
			},
		},
	}
	batch, err := service.AppendBatch(ctx, book.ID, baseline.ID, batchInput)
	if err != nil {
		t.Fatal(err)
	}
	if len(batch.Events) != 2 ||
		batch.Events[0].Kind != "baseline" ||
		batch.Events[0].PredecessorID == nil ||
		*batch.Events[0].PredecessorID != second.Event.ID ||
		batch.Events[1].PredecessorID == nil ||
		*batch.Events[1].PredecessorID != batch.Events[0].ID ||
		batch.HeadEventID != batch.Events[1].ID {
		t.Fatalf("unexpected batch result: %+v", batch)
	}
	if batch.EventIDs["c"] != batch.Events[0].ID || batch.EventIDs["d"] != batch.Events[1].ID {
		t.Fatalf("event IDs = %+v", batch.EventIDs)
	}
	if len(batch.Causality) != 2 ||
		batch.Causality[0].SourceEventID != first.Event.ID ||
		batch.Causality[0].TargetEventID != batch.Events[0].ID ||
		batch.Causality[1].SourceEventID != batch.Events[0].ID ||
		batch.Causality[1].TargetEventID != batch.Events[1].ID {
		t.Fatalf("causality = %+v", batch.Causality)
	}
	requireLatestAppend(t, service, ctx, book.ID, &app.LatestAppend{
		BranchID:   baseline.ID,
		BranchName: baseline.Name,
		EventID:    batch.HeadEventID,
		EventTitle: batch.Events[len(batch.Events)-1].Title,
	})

	later, err := service.Append(ctx, book.ID, baseline.ID, app.AppendInput{
		ExpectedRevision: 1,
		OperationID:      "batch-integration-later",
		ExpectedHeadID:   &batch.HeadEventID,
		Event:            app.EventInput{Title: "E", Body: "Baseline continued"},
	})
	if err != nil {
		t.Fatal(err)
	}
	laterLatestAppend := &app.LatestAppend{
		BranchID:   baseline.ID,
		BranchName: baseline.Name,
		EventID:    later.Event.ID,
		EventTitle: later.Event.Title,
	}
	requireLatestAppend(t, service, ctx, book.ID, laterLatestAppend)
	replayed, err := service.AppendBatch(ctx, book.ID, baseline.ID, batchInput)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(replayed, batch) {
		t.Fatalf("replayed batch changed:\nfirst: %+v\nreplay: %+v", batch, replayed)
	}
	requireLatestAppend(t, service, ctx, book.ID, laterLatestAppend)

	fork, err := service.Fork(ctx, book.ID, baseline.ID, app.ForkInput{
		Name:       "Alternative",
		Hypothesis: "What if the extension were delayed?",
		EventID:    second.Event.ID,
	})
	if err != nil {
		t.Fatal(err)
	}
	requireLatestAppend(t, service, ctx, book.ID, laterLatestAppend)
	forkBatch, err := service.AppendBatch(ctx, book.ID, fork.ID, app.BatchInput{
		ExpectedRevision: 1,
		OperationID:      "batch-integration-fork",
		ExpectedHeadID:   &second.Event.ID,
		Events: []app.BatchEvent{
			{Key: "f", EventInput: app.EventInput{Title: "F", Body: "Community extension"}},
			{Key: "g", EventInput: app.EventInput{Title: "G", Body: "Upstream adoption"}},
		},
		Causality: []app.CausalInput{{
			Source:      app.EventRef{Key: "f"},
			TargetKey:   "g",
			Explanation: "Community work informed adoption",
		}},
	})
	if err != nil {
		t.Fatal(err)
	}
	if forkBatch.Events[0].Kind != "speculation" || forkBatch.Events[1].Kind != "speculation" {
		t.Fatalf("fork event kinds = %+v", forkBatch.Events)
	}
	forkLatestAppend := &app.LatestAppend{
		BranchID:   fork.ID,
		BranchName: fork.Name,
		EventID:    forkBatch.HeadEventID,
		EventTitle: forkBatch.Events[len(forkBatch.Events)-1].Title,
	}
	requireLatestAppend(t, service, ctx, book.ID, forkLatestAppend)

	listedBooks, err := service.ListBooks(ctx)
	if err != nil {
		t.Fatal(err)
	}
	var listedBook *app.Book
	for index := range listedBooks {
		if listedBooks[index].ID == book.ID {
			listedBook = &listedBooks[index]
			break
		}
	}
	if listedBook == nil || !reflect.DeepEqual(listedBook.LatestAppend, forkLatestAppend) {
		t.Fatalf("listed latest append = %+v, want %+v", listedBook, forkLatestAppend)
	}
	graph, err := service.ReadGraph(ctx, book.ID)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(graph.Book.LatestAppend, forkLatestAppend) {
		t.Fatalf("graph latest append = %+v, want %+v", graph.Book.LatestAppend, forkLatestAppend)
	}
	contextResult, err := service.ReadContext(ctx, book.ID, fork.ID, app.ContextInput{})
	if err != nil {
		t.Fatal(err)
	}
	encoded, err := json.Marshal(contextResult.Book)
	if err != nil {
		t.Fatal(err)
	}
	var fields map[string]any
	if err := json.Unmarshal(encoded, &fields); err != nil {
		t.Fatal(err)
	}
	if _, present := fields["latestAppend"]; present || fields["id"] != book.ID {
		t.Fatalf("unexpected context book: %s", encoded)
	}

	_, err = service.AppendBatch(ctx, book.ID, fork.ID, app.BatchInput{
		ExpectedRevision: 1,
		OperationID:      "batch-integration-sibling",
		ExpectedHeadID:   &forkBatch.HeadEventID,
		Events: []app.BatchEvent{
			{Key: "h", EventInput: app.EventInput{Title: "H", Body: "Invalid sibling"}},
		},
		Causality: []app.CausalInput{{
			Source:      app.EventRef{EventID: later.Event.ID},
			TargetKey:   "h",
			Explanation: "A baseline-only event must not be visible",
		}},
	})
	if !errors.Is(err, app.ErrOutsideHistory) {
		t.Fatalf("sibling causality error = %v, want ErrOutsideHistory", err)
	}
	requireLatestAppend(t, service, ctx, book.ID, forkLatestAppend)
	forkHistory, err := service.ReadBranch(ctx, book.ID, fork.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(forkHistory.Events) != 4 ||
		forkHistory.Branch.HeadEventID == nil ||
		*forkHistory.Branch.HeadEventID != forkBatch.HeadEventID ||
		len(forkHistory.Causality) != 1 {
		t.Fatalf("sibling rejection changed fork: %+v", forkHistory)
	}

	otherBook, err := service.CreateBook(ctx, "P3 other book", "")
	if err != nil {
		t.Fatal(err)
	}
	otherBranches, err := service.ListBranches(ctx, otherBook.ID)
	if err != nil {
		t.Fatal(err)
	}
	otherEvent, err := service.Append(ctx, otherBook.ID, otherBranches[0].ID, app.AppendInput{
		ExpectedRevision: 1,
		OperationID:      "batch-integration-other-book",
		Event:            app.EventInput{Title: "Other", Body: "Other book event"},
	})
	if err != nil {
		t.Fatal(err)
	}
	_, err = service.AppendBatch(ctx, book.ID, baseline.ID, app.BatchInput{
		ExpectedRevision: 1,
		OperationID:      "batch-integration-cross-book",
		ExpectedHeadID:   &later.Event.ID,
		Events: []app.BatchEvent{
			{Key: "cross", EventInput: app.EventInput{Title: "Cross", Body: "Invalid cross-book"}},
		},
		Causality: []app.CausalInput{{
			Source:      app.EventRef{EventID: otherEvent.Event.ID},
			TargetKey:   "cross",
			Explanation: "A different book must not become visible",
		}},
	})
	if !errors.Is(err, app.ErrOutsideHistory) {
		t.Fatalf("cross-book causality error = %v, want ErrOutsideHistory", err)
	}
	requireLatestAppend(t, service, ctx, book.ID, forkLatestAppend)
	baselineHistory, err := service.ReadBranch(ctx, book.ID, baseline.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(baselineHistory.Events) != 5 ||
		baselineHistory.Branch.HeadEventID == nil ||
		*baselineHistory.Branch.HeadEventID != later.Event.ID ||
		len(baselineHistory.Causality) != 2 {
		t.Fatalf("cross-book rejection changed baseline: %+v", baselineHistory)
	}

	edited, err := service.UpdateEvent(ctx, book.ID, baseline.ID, batch.Events[0].ID, app.EventEdit{
		ExpectedRevision: baselineHistory.Revision,
		ExpectedHeadID:   baselineHistory.Branch.HeadEventID,
		Event:            app.EventInput{Title: "Corrected", Body: "Revised after append"},
	})
	if err != nil || edited.ConfirmationRequired {
		t.Fatalf("correct batch event: %+v, %v", edited, err)
	}
	original, err := service.AppendBatch(ctx, book.ID, baseline.ID, batchInput)
	if err != nil || !reflect.DeepEqual(original, batch) {
		t.Fatalf("replay after correction returned %+v, %v", original, err)
	}
	requireLatestAppend(t, service, ctx, book.ID, forkLatestAppend)
	after, err := service.ReadBranch(ctx, book.ID, baseline.ID)
	if err != nil || after.Revision != edited.Revision || after.Events[2].Body != "Revised after append" {
		t.Fatalf("replay overwrote correction: %+v, %v", after, err)
	}
}

func requireLatestAppend(
	t *testing.T,
	service *app.Service,
	ctx context.Context,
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
