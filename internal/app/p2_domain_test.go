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
			defer func() {
				if cur, err := svc.GetBook(ctx, book.ID); err == nil {
					_, _ = svc.DeleteBook(ctx, book.ID, app.DeleteInput{
						Confirm: true, ExpectedRevision: cur.Revision, ExpectedChangeVersion: cur.ChangeVersion,
					})
				}
			}()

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
			if len(histCtx.ActiveHypotheses) != 0 {
				t.Fatalf("expected no active hypotheses before fork event, got %+v", histCtx.ActiveHypotheses)
			}
			for _, entry := range histCtx.Lineage {
				if entry.ForkEventID != nil && *entry.ForkEventID != first.Event.ID {
					t.Fatalf("future forkEventId leaked in lineage: %+v", entry)
				}
			}

			// First page (omitting SnapshotHeadID) and second page (explicit SnapshotHeadID) must match Lineage trimming.
			baseTail, err := svc.Append(ctx, book.ID, book.BaselineBranchID, app.AppendInput{
				ExpectedRevision: rev,
				OperationID:      "p2-base-future",
				ExpectedHeadID:   &b1.HeadEventID,
				Event:            app.EventInput{Title: "Future base", Body: "after fork"},
			})
			if err != nil {
				t.Fatal(err)
			}
			page1, err := svc.ReadContext(app.PublicRead(ctx), book.ID, child.ID, app.ContextInput{Limit: 1})
			if err != nil {
				t.Fatal(err)
			}
			if page1.SnapshotHeadID == nil || page1.NextAfterEventID == nil {
				t.Fatalf("expected snapshot head and next cursor on page1, got %+v", page1)
			}
			page2, err := svc.ReadContext(app.PublicRead(ctx), book.ID, child.ID, app.ContextInput{
				SnapshotHeadID:   page1.SnapshotHeadID,
				AfterEventID:     *page1.NextAfterEventID,
				ExpectedRevision: page1.Revision,
				Limit:            10,
			})
			if err != nil {
				t.Fatal(err)
			}
			for i := range page1.Lineage {
				if page1.Lineage[i].HeadEventID != nil && *page1.Lineage[i].HeadEventID == baseTail.Event.ID {
					t.Fatalf("page1 lineage leaked future parent headEventId: %+v", page1.Lineage[i])
				}
				if (page1.Lineage[i].HeadEventID == nil) != (page2.Lineage[i].HeadEventID == nil) {
					t.Fatalf("page1 vs page2 lineage head mismatch: p1=%+v p2=%+v", page1.Lineage[i], page2.Lineage[i])
				}
			}

			// Concurrent PublicRead vs UpdateBook(visibility) must never panic or return unexpected errors.
			var visWG sync.WaitGroup
			visErrCh := make(chan error, 4)
			visStart := make(chan struct{})
			for i := range 2 {
				visWG.Add(2)
				go func(idx int) {
					defer visWG.Done()
					<-visStart
					_, err := svc.ReadContext(app.PublicRead(ctx), book.ID, child.ID, app.ContextInput{Limit: 10})
					if err != nil && !errors.Is(err, app.ErrNotFound) && !errors.Is(err, app.ErrOutsideHistory) {
						visErrCh <- fmt.Errorf("PublicRead %d: %w", idx, err)
					}
				}(i)
				go func(idx int) {
					defer visWG.Done()
					<-visStart
					targetVis := "private"
					if idx%2 == 1 {
						targetVis = "public"
					}
					var c *app.ConflictError
					_, err := svc.UpdateBook(ctx, book.ID, app.BookEdit{
						Title: book.Title, Description: book.Description, Visibility: targetVis, ExpectedRevision: rev,
					})
					if err != nil && !errors.As(err, &c) {
						visErrCh <- fmt.Errorf("UpdateBook %d: %w", idx, err)
					}
				}(i)
			}
			close(visStart)
			visWG.Wait()
			close(visErrCh)
			for err := range visErrCh {
				t.Fatal(err)
			}
			curBook, err := svc.GetBook(ctx, book.ID)
			if err != nil {
				t.Fatal(err)
			}
			rev = curBook.Revision

			// DeleteBook conflict must expose CurrentChangeVersion.
			_, err = svc.DeleteBook(ctx, book.ID, app.DeleteInput{
				Confirm:               true,
				ExpectedRevision:      rev,
				ExpectedChangeVersion: 1,
			})
			if !errors.As(err, &conflict) || conflict.CurrentChangeVersion <= 1 {
				t.Fatalf("expected CurrentChangeVersion > 1 on DeleteBook conflict, got %+v", conflict)
			}

			// Concurrent interleaving of Append, Fork, UpdateEvent, DeleteBranch, DeleteBook must only return expected domain errors.
			var wg sync.WaitGroup
			start := make(chan struct{})
			errCh := make(chan error, 5)
			for i := range 5 {
				wg.Add(1)
				go func(idx int) {
					defer wg.Done()
					<-start
					var opErr error
					switch idx {
					case 0:
						_, opErr = svc.Append(ctx, book.ID, book.BaselineBranchID, app.AppendInput{
							ExpectedRevision: rev,
							OperationID:      fmt.Sprintf("race-app-%d", idx),
							ExpectedHeadID:   &b1.HeadEventID,
							Event:            app.EventInput{Title: "Race", Body: "Race"},
						})
					case 1:
						_, opErr = svc.Fork(ctx, book.ID, book.BaselineBranchID, app.ForkInput{
							Name: "Race Fork", Hypothesis: "h", EventID: b1.HeadEventID, ExpectedRevision: rev,
						})
					case 2:
						_, opErr = svc.UpdateEvent(ctx, book.ID, book.BaselineBranchID, b1.Events[0].ID, app.EventEdit{
							ExpectedRevision: rev, ExpectedHeadID: &b1.HeadEventID,
							Event: app.EventInput{Title: "Edited", Body: "Edited"},
						})
					case 3:
						_, opErr = svc.DeleteBranch(ctx, book.ID, child.ID, app.DeleteInput{
							Confirm: true, ExpectedRevision: rev, ExpectedHeadID: child.HeadEventID,
						})
					case 4:
						_, opErr = svc.DeleteBook(ctx, book.ID, app.DeleteInput{
							Confirm: true, ExpectedRevision: rev, ExpectedChangeVersion: conflict.CurrentChangeVersion,
						})
					}
					if opErr != nil {
						var c *app.ConflictError
						if !errors.Is(opErr, app.ErrNotFound) &&
							!errors.As(opErr, &c) &&
							!errors.Is(opErr, app.ErrOutsideHistory) {
							errCh <- fmt.Errorf("goroutine %d unexpected error: %w", idx, opErr)
						}
					}
				}(i)
			}
			close(start)
			wg.Wait()
			close(errCh)
			for err := range errCh {
				t.Fatal(err)
			}
		})
	}
}
