package app_test

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync"
	"testing"

	"github.com/xswt442-cmd/regyre/internal/app"
)

func TestP2IdempotencyPublicReadAndSnapshotTrim(t *testing.T) {
	for _, backend := range dualBackends(t) {
		t.Run(backend.name, func(t *testing.T) {
			svc, cleanup := backend.open(t)
			defer cleanup()

			ctx := context.Background()
			book, err := svc.CreateBook(ctx, "P2 Book", "private initially")
			if err != nil {
				t.Fatal(err)
			}

			// Private book must be hidden from PublicRead.
			if _, err := svc.GetBook(app.PublicRead(ctx), book.ID); !errors.Is(err, app.ErrNotFound) {
				t.Fatalf("PublicRead GetBook private = %v, want ErrNotFound", err)
			}
			if _, err := svc.ReadContext(app.PublicRead(ctx), book.ID, book.BaselineBranchID, app.ContextInput{}); !errors.Is(err, app.ErrNotFound) {
				t.Fatalf("PublicRead ReadContext private = %v, want ErrNotFound", err)
			}

			// Publish book.
			upd, err := svc.UpdateBook(ctx, book.ID, app.BookEdit{
				Title:            book.Title,
				Description:      book.Description,
				Visibility:       "public",
				ExpectedRevision: book.Revision,
			})
			if err != nil {
				t.Fatal(err)
			}
			rev := upd.Revision

			// Equivalent Append retries (trimmed opId/title, nil vs empty sources) must replay.
			first, err := svc.Append(ctx, book.ID, book.BaselineBranchID, app.AppendInput{
				ExpectedRevision: rev,
				OperationID:      "  op-equiv-1  ",
				Event:            app.EventInput{Title: "  First Event  ", Body: "Body 1", Sources: nil},
			})
			if err != nil {
				t.Fatal(err)
			}
			replay, err := svc.Append(ctx, book.ID, book.BaselineBranchID, app.AppendInput{
				ExpectedRevision: rev,
				OperationID:      "op-equiv-1",
				Event:            app.EventInput{Title: "First Event", Body: "Body 1", Sources: []app.Source{}},
			})
			if err != nil {
				t.Fatalf("equivalent retry failed: %v", err)
			}
			if replay.Event.ID != first.Event.ID {
				t.Fatalf("expected replayed event %s, got %s", first.Event.ID, replay.Event.ID)
			}

			// Reusing opId with a different payload must return clear message.
			_, err = svc.Append(ctx, book.ID, book.BaselineBranchID, app.AppendInput{
				ExpectedRevision: rev,
				OperationID:      "op-equiv-1",
				Event:            app.EventInput{Title: "Different Event", Body: "Body 1"},
			})
			var conflict *app.ConflictError
			if !errors.As(err, &conflict) || !strings.Contains(conflict.Message, "different payload") {
				t.Fatalf("expected payload conflict message, got %v", err)
			}

			// AppendBatch equivalent retry with uppercase UUID in expectedHeadId.
			upperHead := strings.ToUpper(first.HeadEventID)
			b1, err := svc.AppendBatch(ctx, book.ID, book.BaselineBranchID, app.BatchInput{
				ExpectedRevision: rev,
				OperationID:      " op-batch-1 ",
				ExpectedHeadID:   &first.HeadEventID,
				Events: []app.BatchEvent{{
					Key:        "k2",
					EventInput: app.EventInput{Title: "Second", Body: "Body 2", Sources: nil},
				}},
			})
			if err != nil {
				t.Fatal(err)
			}
			b2, err := svc.AppendBatch(ctx, book.ID, book.BaselineBranchID, app.BatchInput{
				ExpectedRevision: rev,
				OperationID:      "op-batch-1",
				ExpectedHeadID:   &upperHead,
				Events: []app.BatchEvent{{
					Key:        "k2",
					EventInput: app.EventInput{Title: "  Second  ", Body: "Body 2", Sources: []app.Source{}},
				}},
			})
			if err != nil {
				t.Fatalf("equivalent batch retry failed: %v", err)
			}
			if b2.HeadEventID != b1.HeadEventID {
				t.Fatalf("expected batch replay head %s, got %s", b1.HeadEventID, b2.HeadEventID)
			}

			// Fork with stale expectedRevision must conflict; matching succeeds.
			_, err = svc.Fork(ctx, book.ID, book.BaselineBranchID, app.ForkInput{
				Name:             "Stale Fork",
				Hypothesis:       "stale",
				EventID:          b1.HeadEventID,
				ExpectedRevision: rev + 99,
			})
			if !errors.As(err, &conflict) {
				t.Fatalf("expected ConflictError for stale Fork, got %v", err)
			}
			child, err := svc.Fork(ctx, book.ID, book.BaselineBranchID, app.ForkInput{
				Name:             "Child",
				Hypothesis:       "child hypothesis",
				EventID:          b1.HeadEventID,
				ExpectedRevision: rev,
			})
			if err != nil {
				t.Fatal(err)
			}

			// Historical snapshot before child's forkEventId must trim lineage ForkEventID/HeadEventID and hypothesis.
			snap := first.Event.ID
			histCtx, err := svc.ReadContext(app.PublicRead(ctx), book.ID, child.ID, app.ContextInput{
				SnapshotHeadID: &snap,
				Limit:          10,
			})
			if err != nil {
				t.Fatal(err)
			}
			if histCtx.Branch.ForkEventID != nil || histCtx.Branch.Hypothesis != "" {
				t.Fatalf("expected child fork metadata trimmed at snapshot, got %+v", histCtx.Branch)
			}
			for _, entry := range histCtx.Lineage {
				if entry.ForkEventID != nil && *entry.ForkEventID != first.Event.ID {
					t.Fatalf("future forkEventId leaked in lineage: %+v", entry)
				}
			}

			// DeleteBook conflict must expose CurrentChangeVersion.
			_, err = svc.DeleteBook(ctx, book.ID, app.DeleteInput{
				Confirm:               true,
				ExpectedRevision:      rev,
				ExpectedChangeVersion: 1,
			})
			if !errors.As(err, &conflict) || conflict.CurrentChangeVersion <= 1 {
				t.Fatalf("expected CurrentChangeVersion > 1 on DeleteBook conflict, got %+v", conflict)
			}

			// Concurrent interleaving of Append, Fork, UpdateEvent, DeleteBranch, DeleteBook must never panic or return 5xx-like errors.
			var wg sync.WaitGroup
			for i := range 5 {
				wg.Add(1)
				go func(idx int) {
					defer wg.Done()
					switch idx {
					case 0:
						_, _ = svc.Append(ctx, book.ID, book.BaselineBranchID, app.AppendInput{
							ExpectedRevision: rev,
							OperationID:      fmt.Sprintf("race-app-%d", idx),
							ExpectedHeadID:   &b1.HeadEventID,
							Event:            app.EventInput{Title: "Race", Body: "Race"},
						})
					case 1:
						_, _ = svc.Fork(ctx, book.ID, book.BaselineBranchID, app.ForkInput{
							Name: "Race Fork", Hypothesis: "h", EventID: b1.HeadEventID, ExpectedRevision: rev,
						})
					case 2:
						_, _ = svc.UpdateEvent(ctx, book.ID, book.BaselineBranchID, b1.Events[0].ID, app.EventEdit{
							ExpectedRevision: rev, ExpectedHeadID: &b1.HeadEventID,
							Event: app.EventInput{Title: "Edited", Body: "Edited"},
						})
					case 3:
						_, _ = svc.DeleteBranch(ctx, book.ID, child.ID, app.DeleteInput{
							Confirm: true, ExpectedRevision: rev, ExpectedHeadID: child.HeadEventID,
						})
					case 4:
						_, _ = svc.DeleteBook(ctx, book.ID, app.DeleteInput{
							Confirm: true, ExpectedRevision: rev, ExpectedChangeVersion: conflict.CurrentChangeVersion,
						})
					}
				}(i)
			}
			wg.Wait()
		})
	}
}
