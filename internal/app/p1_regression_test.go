package app_test

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/xswt442-cmd/regyre/internal/app"
)

type spyReadRepo struct {
	book     app.Book
	branches []app.Branch
	events   map[string]app.Event
	order    []string
	edges    []app.CausalEdge

	getBookCalls             int
	loadVisibleIDsCalls      int
	loadVisibleEventsCalls   int
	loadVisibleOrderCalls    int
	loadEventsByIDsCalls     int
	lastLoadedEventIDs       []string
	loadCausalForEventsCalls int
	loadCausalByTargetsCalls int
	lastCausalTargetIDs      []string
}

func (s *spyReadRepo) BookExists(context.Context, string) (bool, error) { return true, nil }

func (s *spyReadRepo) GetBook(context.Context, string) (app.Book, error) {
	s.getBookCalls++
	return s.book, nil
}

func (s *spyReadRepo) ListBooks(context.Context, bool) ([]app.Book, error) {
	return []app.Book{s.book}, nil
}

func (s *spyReadRepo) GetBranch(_ context.Context, _, branchID string) (app.Branch, error) {
	for _, b := range s.branches {
		if b.ID == branchID {
			return b, nil
		}
	}
	return app.Branch{}, app.ErrNotFound
}

func (s *spyReadRepo) ListBranches(context.Context, string) ([]app.Branch, error) {
	return slices.Clone(s.branches), nil
}

func (s *spyReadRepo) LoadLineage(_ context.Context, branchID string) ([]app.Branch, error) {
	b, err := s.GetBranch(context.Background(), s.book.ID, branchID)
	if err != nil {
		return nil, err
	}
	return []app.Branch{b}, nil
}

func (s *spyReadRepo) LoadVisibleEvents(context.Context, string) ([]app.Event, error) {
	s.loadVisibleEventsCalls++
	return nil, errors.New("unexpected LoadVisibleEvents call")
}

func (s *spyReadRepo) LoadVisibleEventIDs(context.Context, string) (map[string]struct{}, error) {
	s.loadVisibleIDsCalls++
	out := make(map[string]struct{}, len(s.order))
	for _, id := range s.order {
		out[id] = struct{}{}
	}
	return out, nil
}

func (s *spyReadRepo) LoadVisibleEventOrder(context.Context, string) ([]string, error) {
	s.loadVisibleOrderCalls++
	return slices.Clone(s.order), nil
}

func (s *spyReadRepo) LoadEventsByIDs(_ context.Context, eventIDs []string) ([]app.Event, error) {
	s.loadEventsByIDsCalls++
	s.lastLoadedEventIDs = slices.Clone(eventIDs)
	out := make([]app.Event, 0, len(eventIDs))
	for _, id := range eventIDs {
		if ev, ok := s.events[id]; ok {
			out = append(out, ev)
		}
	}
	return out, nil
}

func (s *spyReadRepo) LoadBookEvents(context.Context, string) ([]app.Event, error) {
	return nil, nil
}

func (s *spyReadRepo) LoadCausalEdgesForEvents(context.Context, []string) ([]app.CausalEdge, error) {
	s.loadCausalForEventsCalls++
	return nil, errors.New("unexpected LoadCausalEdgesForEvents call")
}

func (s *spyReadRepo) LoadCausalEdgesByTargets(_ context.Context, targetEventIDs []string) ([]app.CausalEdge, error) {
	s.loadCausalByTargetsCalls++
	s.lastCausalTargetIDs = slices.Clone(targetEventIDs)
	targets := make(map[string]struct{}, len(targetEventIDs))
	for _, id := range targetEventIDs {
		targets[id] = struct{}{}
	}
	out := make([]app.CausalEdge, 0)
	for _, edge := range s.edges {
		if _, ok := targets[edge.TargetEventID]; ok {
			out = append(out, edge)
		}
	}
	return out, nil
}

func (s *spyReadRepo) LoadBookCausalEdges(context.Context, string) ([]app.CausalEdge, error) {
	return nil, nil
}

type spyStore struct {
	repo *spyReadRepo
}

func (s *spyStore) Ping(context.Context) error { return nil }
func (s *spyStore) ReadTx(_ context.Context, fn func(app.ReadRepo) error) error {
	return fn(s.repo)
}
func (s *spyStore) WriteTx(context.Context, func(app.WriteRepo) error) error {
	return errors.New("read-only spy store")
}

func TestReadContextPaginationSpy(t *testing.T) {
	bookID := "11111111-1111-4111-8111-111111111111"
	branchID := "22222222-2222-4222-8222-222222222222"
	otherEventID := "99999999-9999-4999-8999-999999999999"

	ids := make([]string, 10)
	events := make(map[string]app.Event, 10)
	for i := range 10 {
		id := fmt.Sprintf("00000000-0000-4000-8000-%012d", i+1)
		ids[i] = id
		var pred *string
		if i > 0 {
			p := ids[i-1]
			pred = &p
		}
		events[id] = app.Event{
			ID:            id,
			BranchID:      branchID,
			PredecessorID: pred,
			Title:         fmt.Sprintf("Event %d", i+1),
			Body:          fmt.Sprintf("Body %d", i+1),
			Kind:          "baseline",
			Sources:       []app.Source{},
		}
	}

	headID := ids[9]
	repo := &spyReadRepo{
		book: app.Book{
			ID:               bookID,
			Title:            "Spy Book",
			Visibility:       "public",
			Revision:         3,
			ChangeVersion:    3,
			BaselineBranchID: branchID,
			UpdatedAt:        time.Now().UTC(),
		},
		branches: []app.Branch{{
			ID:          branchID,
			BookID:      bookID,
			Name:        "Baseline",
			Baseline:    true,
			HeadEventID: &headID,
		}},
		events: events,
		order:  ids,
		edges: []app.CausalEdge{
			{SourceEventID: ids[0], TargetEventID: ids[3], Explanation: "visible page target"},
			{SourceEventID: ids[0], TargetEventID: ids[8], Explanation: "visible selected target"},
			{SourceEventID: otherEventID, TargetEventID: ids[4], Explanation: "non-visible source"},
		},
	}

	svc := app.New(&spyStore{repo: repo})
	ctx := app.PublicRead(context.Background())

	snap := headID
	got, err := svc.ReadContext(ctx, bookID, branchID, app.ContextInput{
		SnapshotHeadID:   &snap,
		AfterEventID:     ids[2],
		EventID:          ids[8],
		Limit:            2,
		ExpectedRevision: 3,
	})
	if err != nil {
		t.Fatalf("ReadContext failed: %v", err)
	}

	if repo.getBookCalls != 1 {
		t.Fatalf("expected 1 GetBook call, got %d", repo.getBookCalls)
	}
	if repo.loadVisibleIDsCalls != 0 {
		t.Fatalf("expected LoadVisibleEventIDs to short-circuit, got %d calls", repo.loadVisibleIDsCalls)
	}
	if repo.loadVisibleEventsCalls != 0 {
		t.Fatalf("expected 0 LoadVisibleEvents calls, got %d", repo.loadVisibleEventsCalls)
	}
	if repo.loadVisibleOrderCalls != 1 {
		t.Fatalf("expected 1 LoadVisibleEventOrder call, got %d", repo.loadVisibleOrderCalls)
	}
	if repo.loadEventsByIDsCalls != 1 {
		t.Fatalf("expected 1 LoadEventsByIDs call, got %d", repo.loadEventsByIDsCalls)
	}
	wantFetch := []string{ids[3], ids[4], ids[8]}
	if !slices.Equal(repo.lastLoadedEventIDs, wantFetch) {
		t.Fatalf("LoadEventsByIDs = %v, want %v", repo.lastLoadedEventIDs, wantFetch)
	}
	if repo.loadCausalForEventsCalls != 0 {
		t.Fatalf("expected 0 LoadCausalEdgesForEvents calls, got %d", repo.loadCausalForEventsCalls)
	}
	if repo.loadCausalByTargetsCalls != 1 {
		t.Fatalf("expected 1 LoadCausalEdgesByTargets call, got %d", repo.loadCausalByTargetsCalls)
	}
	if !slices.Equal(repo.lastCausalTargetIDs, wantFetch) {
		t.Fatalf("LoadCausalEdgesByTargets = %v, want %v", repo.lastCausalTargetIDs, wantFetch)
	}

	if len(got.Events) != 2 || got.Events[0].ID != ids[3] || got.Events[1].ID != ids[4] {
		t.Fatalf("unexpected page events: %+v", got.Events)
	}
	if got.SelectedEvent == nil || got.SelectedEvent.ID != ids[8] {
		t.Fatalf("unexpected SelectedEvent: %+v", got.SelectedEvent)
	}
	if got.NextAfterEventID == nil || *got.NextAfterEventID != ids[4] {
		t.Fatalf("unexpected NextAfterEventID: %v", got.NextAfterEventID)
	}
	if len(got.Causality) != 2 {
		t.Fatalf("expected 2 visible causality edges, got %d: %+v", len(got.Causality), got.Causality)
	}
}

func TestP1DualStorePaginationAndImpactedBranches(t *testing.T) {
	for _, backend := range dualBackends(t) {
		t.Run(backend.name, func(t *testing.T) {
			svc, cleanup := backend.open(t)
			defer cleanup()

			ctx := context.Background()
			publicBook, err := svc.CreateBook(ctx, "Public Chronicle", "p1 pagination and impact")
			if err != nil {
				t.Fatal(err)
			}
			defer func() {
				if current, err := svc.GetBook(ctx, publicBook.ID); err == nil {
					_, _ = svc.DeleteBook(ctx, publicBook.ID, app.DeleteInput{
						Confirm:               true,
						ExpectedRevision:      current.Revision,
						ExpectedChangeVersion: current.ChangeVersion,
					})
				}
			}()
			privateBook, err := svc.CreateBook(ctx, "Private Chronicle", "hidden from public")
			if err != nil {
				t.Fatal(err)
			}
			defer func() {
				if current, err := svc.GetBook(ctx, privateBook.ID); err == nil {
					_, _ = svc.DeleteBook(ctx, privateBook.ID, app.DeleteInput{
						Confirm:               true,
						ExpectedRevision:      current.Revision,
						ExpectedChangeVersion: current.ChangeVersion,
					})
				}
			}()
			updBook, err := svc.UpdateBook(ctx, publicBook.ID, app.BookEdit{
				Title:            publicBook.Title,
				Description:      publicBook.Description,
				Visibility:       "public",
				ExpectedRevision: publicBook.Revision,
			})
			if err != nil {
				t.Fatal(err)
			}
			rev := updBook.Revision

			publicList, err := svc.ListBooks(app.PublicRead(ctx))
			if err != nil {
				t.Fatal(err)
			}
			for _, b := range publicList {
				if b.ID == privateBook.ID {
					t.Fatalf("private book %s leaked into PublicRead ListBooks", privateBook.ID)
				}
			}

			// Append 120 events on baseline in two batches.
			batch1 := make([]app.BatchEvent, 60)
			for i := range 60 {
				batch1[i] = app.BatchEvent{
					Key: fmt.Sprintf("b1-%d", i),
					EventInput: app.EventInput{
						Title: fmt.Sprintf("Base %03d", i),
						Body:  fmt.Sprintf("Body %03d", i),
						Sources: []app.Source{{
							Label: fmt.Sprintf("Src %03d", i),
							URL:   "https://example.test/src",
						}},
					},
				}
			}
			b1Res, err := svc.AppendBatch(ctx, publicBook.ID, publicBook.BaselineBranchID, app.BatchInput{
				ExpectedRevision: rev,
				OperationID:      "p1-batch-1",
				Events:           batch1,
			})
			if err != nil {
				t.Fatal(err)
			}

			batch2 := make([]app.BatchEvent, 60)
			for i := range 60 {
				batch2[i] = app.BatchEvent{
					Key: fmt.Sprintf("b2-%d", i),
					EventInput: app.EventInput{
						Title: fmt.Sprintf("Base %03d", 60+i),
						Body:  fmt.Sprintf("Body %03d", 60+i),
					},
				}
			}
			b2Res, err := svc.AppendBatch(ctx, publicBook.ID, publicBook.BaselineBranchID, app.BatchInput{
				ExpectedRevision: rev,
				OperationID:      "p1-batch-2",
				ExpectedHeadID:   &b1Res.HeadEventID,
				Events:           batch2,
			})
			if err != nil {
				t.Fatal(err)
			}

			// Collect baseline event IDs via ReadBranch.
			baseHist, err := svc.ReadBranch(ctx, publicBook.ID, publicBook.BaselineBranchID)
			if err != nil {
				t.Fatal(err)
			}
			if len(baseHist.Events) != 120 {
				t.Fatalf("expected 120 baseline events, got %d", len(baseHist.Events))
			}

			// Create fork tree: forkA at base[10], forkB from forkA at a[5], sibling at base[5].
			forkA, err := svc.Fork(ctx, publicBook.ID, publicBook.BaselineBranchID, app.ForkInput{
				EventID:    baseHist.Events[10].ID,
				Name:       "Fork A",
				Hypothesis: "branch A",
			})
			if err != nil {
				t.Fatal(err)
			}
			aBatch := make([]app.BatchEvent, 8)
			for i := range 8 {
				aBatch[i] = app.BatchEvent{
					Key:        fmt.Sprintf("a-%d", i),
					EventInput: app.EventInput{Title: fmt.Sprintf("A %d", i), Body: fmt.Sprintf("A body %d", i)},
				}
			}
			aRes, err := svc.AppendBatch(ctx, publicBook.ID, forkA.ID, app.BatchInput{
				ExpectedRevision: rev,
				OperationID:      "p1-fork-a",
				ExpectedHeadID:   forkA.HeadEventID,
				Events:           aBatch,
			})
			if err != nil {
				t.Fatal(err)
			}

			forkB, err := svc.Fork(ctx, publicBook.ID, forkA.ID, app.ForkInput{
				EventID:    aRes.Events[5].ID,
				Name:       "Fork B",
				Hypothesis: "branch B",
			})
			if err != nil {
				t.Fatal(err)
			}
			bRes, err := svc.Append(ctx, publicBook.ID, forkB.ID, app.AppendInput{
				ExpectedRevision: rev,
				OperationID:      "p1-fork-b",
				ExpectedHeadID:   forkB.HeadEventID,
				Event:            app.EventInput{Title: "B 0", Body: "B body 0"},
			})
			if err != nil {
				t.Fatal(err)
			}

			sibling, err := svc.Fork(ctx, publicBook.ID, publicBook.BaselineBranchID, app.ForkInput{
				EventID:    baseHist.Events[5].ID,
				Name:       "Sibling",
				Hypothesis: "sibling branch",
			})
			if err != nil {
				t.Fatal(err)
			}
			_, err = svc.AppendBatch(ctx, publicBook.ID, sibling.ID, app.BatchInput{
				ExpectedRevision: rev,
				OperationID:      "p1-sibling",
				ExpectedHeadID:   sibling.HeadEventID,
				Events: []app.BatchEvent{{
					Key:        "sib-0",
					EventInput: app.EventInput{Title: "Sib 0", Body: "Sib body 0"},
				}},
				Causality: []app.CausalInput{{
					Source:      app.EventRef{EventID: baseHist.Events[2].ID},
					TargetKey:   "sib-0",
					Explanation: "cross-branch causal edge to sibling",
				}},
			})
			if err != nil {
				t.Fatal(err)
			}

			// Paginate baseline with Limit 35 and verify exact order + no cross-branch edge leak.
			var collected []string
			afterID := ""
			snapHead := b2Res.HeadEventID
			for {
				page, err := svc.ReadContext(app.PublicRead(ctx), publicBook.ID, publicBook.BaselineBranchID, app.ContextInput{
					SnapshotHeadID:   &snapHead,
					AfterEventID:     afterID,
					Limit:            35,
					ExpectedRevision: rev,
				})
				if err != nil {
					t.Fatalf("ReadContext page failed: %v", err)
				}
				for _, ev := range page.Events {
					collected = append(collected, ev.ID)
				}
				if len(page.Causality) != 0 {
					t.Fatalf("expected no sibling causality on baseline page, got %+v", page.Causality)
				}
				if page.NextAfterEventID == nil {
					break
				}
				afterID = *page.NextAfterEventID
			}
			if len(collected) != 120 {
				t.Fatalf("paginated %d events, want 120", len(collected))
			}
			for i, ev := range baseHist.Events {
				if collected[i] != ev.ID {
					t.Fatalf("event[%d] = %s, want %s", i, collected[i], ev.ID)
				}
			}

			// Verify ListImpactedBranches equivalence via UpdateEvent confirmation.
			// 1. Leaf on forkB -> only forkB (single branch -> updates directly).
			leafUpd, err := svc.UpdateEvent(ctx, publicBook.ID, forkB.ID, bRes.Event.ID, app.EventEdit{
				ExpectedRevision: rev,
				ExpectedHeadID:   &bRes.HeadEventID,
				Event:            app.EventInput{Title: "B 0 edited", Body: "B body 0 edited"},
			})
			if err != nil {
				t.Fatalf("UpdateEvent leaf failed: %v", err)
			}
			rev = leafUpd.Revision

			// 2. Fork point a[5] -> impacts forkA and forkB (2 branches -> ConfirmationRequired).
			impactA5, err := svc.UpdateEvent(ctx, publicBook.ID, forkB.ID, aRes.Events[5].ID, app.EventEdit{
				ExpectedRevision: rev,
				ExpectedHeadID:   &bRes.HeadEventID,
				Event:            app.EventInput{Title: "A5 edited", Body: "A5 body"},
			})
			if err != nil {
				t.Fatalf("UpdateEvent a[5] failed: %v", err)
			}
			if !impactA5.ConfirmationRequired || len(impactA5.AffectedBranches) != 2 {
				t.Fatalf("expected 2 affected branches for a[5], got %+v", impactA5)
			}

			// 3. Base[10] -> impacts Baseline, forkA, forkB (3 branches).
			impactB10, err := svc.UpdateEvent(ctx, publicBook.ID, publicBook.BaselineBranchID, baseHist.Events[10].ID, app.EventEdit{
				ExpectedRevision: rev,
				ExpectedHeadID:   &b2Res.HeadEventID,
				Event:            app.EventInput{Title: "Base10 edited", Body: "Base10 body"},
			})
			if err != nil {
				t.Fatalf("UpdateEvent base[10] failed: %v", err)
			}
			if !impactB10.ConfirmationRequired || len(impactB10.AffectedBranches) != 3 {
				t.Fatalf("expected 3 affected branches for base[10], got %+v", impactB10)
			}

			// 4. Base[0] -> impacts all 4 branches.
			impactB0, err := svc.UpdateEvent(ctx, publicBook.ID, publicBook.BaselineBranchID, baseHist.Events[0].ID, app.EventEdit{
				ExpectedRevision: rev,
				ExpectedHeadID:   &b2Res.HeadEventID,
				Event:            app.EventInput{Title: "Base0 edited", Body: "Base0 body"},
			})
			if err != nil {
				t.Fatalf("UpdateEvent base[0] failed: %v", err)
			}
			if !impactB0.ConfirmationRequired || len(impactB0.AffectedBranches) != 4 {
				t.Fatalf("expected 4 affected branches for base[0], got %+v", impactB0)
			}

			// Verify wrong bookID UpdateEvent returns ErrNotFound without clobbering sources.
			_, err = svc.UpdateEvent(ctx, privateBook.ID, publicBook.BaselineBranchID, baseHist.Events[0].ID, app.EventEdit{
				ExpectedRevision: 1,
				Event:            app.EventInput{Title: "Wrong book", Body: "Wrong body"},
			})
			if !errors.Is(err, app.ErrNotFound) {
				t.Fatalf("expected ErrNotFound for wrong book UpdateEvent, got %v", err)
			}

			// Mixed concurrent UpdateEvent + Append + Fork + ReadContext stress test.
			var wg sync.WaitGroup
			start := make(chan struct{})
			errCh := make(chan error, 12)
			for g := range 6 {
				wg.Add(1)
				go func(idx int) {
					defer wg.Done()
					<-start
					var opErr error
					switch idx {
					case 0, 1:
						_, opErr = svc.ReadContext(ctx, publicBook.ID, publicBook.BaselineBranchID, app.ContextInput{Limit: 20})
					case 2:
						_, opErr = svc.Append(ctx, publicBook.ID, publicBook.BaselineBranchID, app.AppendInput{
							ExpectedRevision: rev,
							OperationID:      "p1-mixed-append",
							ExpectedHeadID:   &b2Res.HeadEventID,
							Event:            app.EventInput{Title: "Mixed append", Body: "body"},
						})
					case 3:
						_, opErr = svc.Fork(ctx, publicBook.ID, publicBook.BaselineBranchID, app.ForkInput{
							EventID:          baseHist.Events[5].ID,
							Name:             "Mixed fork",
							Hypothesis:       "mixed concurrency",
							ExpectedRevision: rev,
						})
					case 4:
						_, opErr = svc.UpdateEvent(ctx, publicBook.ID, forkB.ID, bRes.Event.ID, app.EventEdit{
							ExpectedRevision: rev,
							ExpectedHeadID:   &bRes.HeadEventID,
							Event:            app.EventInput{Title: "Mixed edit", Body: "body"},
						})
					case 5:
						_, opErr = svc.ReadContext(ctx, publicBook.ID, forkB.ID, app.ContextInput{Limit: 10})
					}
					if opErr != nil {
						var c *app.ConflictError
						if !errors.As(opErr, &c) && !errors.Is(opErr, app.ErrOutsideHistory) {
							errCh <- fmt.Errorf("concurrent op %d: %w", idx, opErr)
						}
					}
				}(g)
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
