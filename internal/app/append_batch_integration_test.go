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
	"github.com/xswt442-cmd/regyre/internal/postgres"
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

	service := app.New(db)
	book, err := service.CreateBook(ctx, "P3 append batch", "")
	if err != nil {
		t.Fatal(err)
	}
	branches, err := service.ListBranches(ctx, book.ID)
	if err != nil {
		t.Fatal(err)
	}
	baseline := branches[0]

	first, err := service.Append(ctx, book.ID, baseline.ID, app.AppendInput{
		OperationID: "batch-integration-first",
		Event:       app.EventInput{Title: "A", Body: "Project established"},
	})
	if err != nil {
		t.Fatal(err)
	}
	second, err := service.Append(ctx, book.ID, baseline.ID, app.AppendInput{
		OperationID:    "batch-integration-second",
		ExpectedHeadID: &first.Event.ID,
		Event:          app.EventInput{Title: "B", Body: "Extension considered"},
	})
	if err != nil {
		t.Fatal(err)
	}

	batchInput := app.BatchInput{
		OperationID:    "batch-integration-events",
		ExpectedHeadID: &second.Event.ID,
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

	later, err := service.Append(ctx, book.ID, baseline.ID, app.AppendInput{
		OperationID:    "batch-integration-later",
		ExpectedHeadID: &batch.HeadEventID,
		Event:          app.EventInput{Title: "E", Body: "Baseline continued"},
	})
	if err != nil {
		t.Fatal(err)
	}
	replayed, err := service.AppendBatch(ctx, book.ID, baseline.ID, batchInput)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(replayed, batch) {
		t.Fatalf("replayed batch changed:\nfirst: %+v\nreplay: %+v", batch, replayed)
	}

	fork, err := service.Fork(ctx, book.ID, baseline.ID, app.ForkInput{
		Name:       "Alternative",
		Hypothesis: "What if the extension were delayed?",
		EventID:    second.Event.ID,
	})
	if err != nil {
		t.Fatal(err)
	}
	forkBatch, err := service.AppendBatch(ctx, book.ID, fork.ID, app.BatchInput{
		OperationID:    "batch-integration-fork",
		ExpectedHeadID: &second.Event.ID,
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

	_, err = service.AppendBatch(ctx, book.ID, fork.ID, app.BatchInput{
		OperationID:    "batch-integration-sibling",
		ExpectedHeadID: &forkBatch.HeadEventID,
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
		OperationID: "batch-integration-other-book",
		Event:       app.EventInput{Title: "Other", Body: "Other book event"},
	})
	if err != nil {
		t.Fatal(err)
	}
	_, err = service.AppendBatch(ctx, book.ID, baseline.ID, app.BatchInput{
		OperationID:    "batch-integration-cross-book",
		ExpectedHeadID: &later.Event.ID,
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
}
