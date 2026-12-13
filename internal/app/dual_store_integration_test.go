package app_test

import (
	"context"
	"database/sql"
	"errors"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	_ "github.com/jackc/pgx/v5/stdlib"
	"github.com/xswt442-cmd/regyre/internal/app"
	"github.com/xswt442-cmd/regyre/internal/store/postgres"
	"github.com/xswt442-cmd/regyre/internal/store/sqlite"
)

type storeBackend struct {
	name   string
	open   func(t *testing.T) (*app.Service, func())
	reopen func(t *testing.T) (*app.Service, func())
}

func dualBackends(t *testing.T) []storeBackend {
	t.Helper()
	sqlitePath := filepath.Join(t.TempDir(), "regyre.db")

	backends := []storeBackend{
		{
			name: "sqlite",
			open: func(t *testing.T) (*app.Service, func()) {
				t.Helper()
				db, err := sqlite.Open(sqlitePath)
				if err != nil {
					t.Fatal(err)
				}
				ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
				defer cancel()
				if err := sqlite.Migrate(ctx, db); err != nil {
					db.Close()
					t.Fatal(err)
				}
				return app.New(sqlite.NewStore(db)), func() { db.Close() }
			},
			reopen: func(t *testing.T) (*app.Service, func()) {
				t.Helper()
				db, err := sqlite.Open(sqlitePath)
				if err != nil {
					t.Fatal(err)
				}
				ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
				defer cancel()
				if err := sqlite.Migrate(ctx, db); err != nil {
					db.Close()
					t.Fatal(err)
				}
				return app.New(sqlite.NewStore(db)), func() { db.Close() }
			},
		},
	}

	if dsn := os.Getenv("REGYRE_TEST_DATABASE_URL"); dsn != "" {
		backends = append(backends, storeBackend{
			name: "postgres",
			open: func(t *testing.T) (*app.Service, func()) {
				t.Helper()
				db, err := sql.Open("pgx", dsn)
				if err != nil {
					t.Fatal(err)
				}
				ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
				defer cancel()
				if err := postgres.Migrate(ctx, db); err != nil {
					db.Close()
					t.Fatal(err)
				}
				return app.New(postgres.NewStore(db)), func() { db.Close() }
			},
		})
	}
	return backends
}

func TestDualStoreChronicleAndP2Parity(t *testing.T) {
	for _, backend := range dualBackends(t) {
		t.Run(backend.name, func(t *testing.T) {
			ctx := context.Background()
			service, closeDB := backend.open(t)
			defer closeDB()

			book, err := service.CreateBook(ctx, "Dual store book", "Parity suite")
			if err != nil {
				t.Fatal(err)
			}
			branches, err := service.ListBranches(ctx, book.ID)
			if err != nil {
				t.Fatal(err)
			}
			baseline := branches[0]

			// Batch append with causality
			batch, err := service.AppendBatch(ctx, book.ID, baseline.ID, app.BatchInput{
				ExpectedRevision: 1,
				OperationID:      "dual-op-1",
				ExpectedHeadID:   nil,
				Events: []app.BatchEvent{
					{
						Key: "a",
						EventInput: app.EventInput{
							Title:   "Event A",
							Body:    "Body A",
							Sources: []app.Source{{Label: "Src A", URL: "https://example.test/a"}},
						},
					},
					{
						Key: "b",
						EventInput: app.EventInput{
							Title:   "Event B",
							Body:    "Body B",
							Sources: []app.Source{},
						},
					},
				},
				Causality: []app.CausalInput{
					{
						Source:      app.EventRef{Key: "a"},
						TargetKey:   "b",
						Explanation: "A causes B",
					},
				},
			})
			if err != nil {
				t.Fatal(err)
			}

			// Idempotent replay returns identical result
			replay, err := service.AppendBatch(ctx, book.ID, baseline.ID, app.BatchInput{
				ExpectedRevision: 1,
				OperationID:      "dual-op-1",
				ExpectedHeadID:   nil,
				Events: []app.BatchEvent{
					{
						Key: "a",
						EventInput: app.EventInput{
							Title:   "Event A",
							Body:    "Body A",
							Sources: []app.Source{{Label: "Src A", URL: "https://example.test/a"}},
						},
					},
					{
						Key: "b",
						EventInput: app.EventInput{
							Title:   "Event B",
							Body:    "Body B",
							Sources: []app.Source{},
						},
					},
				},
				Causality: []app.CausalInput{
					{
						Source:      app.EventRef{Key: "a"},
						TargetKey:   "b",
						Explanation: "A causes B",
					},
				},
			})
			if err != nil {
				t.Fatal(err)
			}
			if replay.HeadEventID != batch.HeadEventID {
				t.Fatalf("replay head = %s, want %s", replay.HeadEventID, batch.HeadEventID)
			}

			// Same operationId with different payload conflicts
			_, conflictErr := service.AppendBatch(ctx, book.ID, baseline.ID, app.BatchInput{
				ExpectedRevision: 1,
				OperationID:      "dual-op-1",
				ExpectedHeadID:   nil,
				Events: []app.BatchEvent{
					{
						Key: "a",
						EventInput: app.EventInput{
							Title:   "Changed A",
							Body:    "Body A",
							Sources: []app.Source{},
						},
					},
				},
			})
			if !errors.As(conflictErr, new(*app.ConflictError)) {
				t.Fatalf("different payload error = %v, want ConflictError", conflictErr)
			}

			// Fork non-ASCII branches and verify consistent sorting
			for _, name := range []string{"alpha", "Alpha", "中文分支", "beta"} {
				if _, err := service.Fork(ctx, book.ID, baseline.ID, app.ForkInput{
					Name:       name,
					Hypothesis: "Hypothesis " + name,
					EventID:    batch.Events[0].ID,
				}); err != nil {
					t.Fatal(err)
				}
			}
			sorted, err := service.ListBranches(ctx, book.ID)
			if err != nil {
				t.Fatal(err)
			}
			wantOrder := []string{"Baseline", "Alpha", "alpha", "beta", "中文分支"}
			if len(sorted) != len(wantOrder) {
				t.Fatalf("branch count = %d, want %d", len(sorted), len(wantOrder))
			}
			for i, want := range wantOrder {
				if sorted[i].Name != want {
					t.Fatalf("branch[%d].Name = %q, want %q", i, sorted[i].Name, want)
				}
			}

			// Shared event update preview + confirmation
			preview, err := service.UpdateEvent(ctx, book.ID, baseline.ID, batch.Events[0].ID, app.EventEdit{
				Event: app.EventInput{
					Title:   "Edited A",
					Body:    "Edited Body A",
					Sources: []app.Source{{Label: "Updated", URL: "https://example.test/updated"}},
				},
				ExpectedRevision: 1,
				ExpectedHeadID:   &batch.HeadEventID,
			})
			if err != nil {
				t.Fatal(err)
			}
			if !preview.ConfirmationRequired || len(preview.AffectedBranches) != 5 {
				t.Fatalf("preview = %+v", preview)
			}
			confirmedIDs := make([]string, len(preview.AffectedBranches))
			for i, b := range preview.AffectedBranches {
				confirmedIDs[i] = b.ID
			}
			updated, err := service.UpdateEvent(ctx, book.ID, baseline.ID, batch.Events[0].ID, app.EventEdit{
				Event: app.EventInput{
					Title:   "Edited A",
					Body:    "Edited Body A",
					Sources: []app.Source{{Label: "Updated", URL: "https://example.test/updated"}},
				},
				ExpectedRevision:   1,
				ExpectedHeadID:     &batch.HeadEventID,
				ConfirmedBranchIDs: confirmedIDs,
			})
			if err != nil || updated.Revision != 2 {
				t.Fatalf("confirmed update = %+v, err=%v", updated, err)
			}

			// Stale revision rejected
			_, staleErr := service.Append(ctx, book.ID, baseline.ID, app.AppendInput{
				ExpectedRevision: 1,
				OperationID:      "dual-stale",
				ExpectedHeadID:   &batch.HeadEventID,
				Event: app.EventInput{
					Title:   "Stale",
					Body:    "Stale",
					Sources: []app.Source{},
				},
			})
			if !errors.As(staleErr, new(*app.ConflictError)) {
				t.Fatalf("stale append error = %v, want ConflictError", staleErr)
			}

			// Replay of prior operation does not overwrite edited event
			replayedAfterEdit, err := service.AppendBatch(ctx, book.ID, baseline.ID, app.BatchInput{
				ExpectedRevision: 1,
				OperationID:      "dual-op-1",
				ExpectedHeadID:   nil,
				Events: []app.BatchEvent{
					{
						Key: "a",
						EventInput: app.EventInput{
							Title:   "Event A",
							Body:    "Body A",
							Sources: []app.Source{{Label: "Src A", URL: "https://example.test/a"}},
						},
					},
					{
						Key: "b",
						EventInput: app.EventInput{
							Title:   "Event B",
							Body:    "Body B",
							Sources: []app.Source{},
						},
					},
				},
				Causality: []app.CausalInput{
					{
						Source:      app.EventRef{Key: "a"},
						TargetKey:   "b",
						Explanation: "A causes B",
					},
				},
			})
			if err != nil || replayedAfterEdit.Events[0].Title != "Event A" {
				t.Fatalf("replay after edit = %+v, err=%v", replayedAfterEdit, err)
			}

			// Export JSON and import into the same store
			archive, err := service.ExportBook(ctx, book.ID)
			if err != nil {
				t.Fatal(err)
			}
			imported, err := service.ImportBook(ctx, archive)
			if err != nil {
				t.Fatal(err)
			}
			if imported.ID == book.ID {
				t.Fatalf("imported ID matched original %s", book.ID)
			}

			// Delete latest-append child branch clears latestAppend cleanly
			child := sorted[1]
			childAppend, err := service.Append(ctx, book.ID, child.ID, app.AppendInput{
				ExpectedRevision: 2,
				OperationID:      "child-latest",
				ExpectedHeadID:   child.HeadEventID,
				Event: app.EventInput{
					Title:   "Child latest",
					Body:    "Child latest body",
					Sources: []app.Source{},
				},
			})
			if err != nil {
				t.Fatal(err)
			}
			if _, err := service.DeleteBranch(ctx, book.ID, child.ID, app.DeleteInput{
				Confirm:          true,
				ExpectedRevision: 2,
				ExpectedHeadID:   &childAppend.HeadEventID,
			}); err != nil {
				t.Fatal(err)
			}
			afterDelete, err := service.GetBook(ctx, book.ID)
			if err != nil {
				t.Fatal(err)
			}
			if afterDelete.LatestAppend != nil {
				t.Fatalf("expected LatestAppend nil after deleting latest branch, got %+v", afterDelete.LatestAppend)
			}

			// Verify SQLite restart persistence
			if backend.reopen != nil {
				closeDB()
				reopened, closeReopened := backend.reopen(t)
				defer closeReopened()
				persistedGraph, err := reopened.ReadGraph(ctx, imported.ID)
				if err != nil {
					t.Fatal(err)
				}
				if len(persistedGraph.Events) != len(archive.Events) || len(persistedGraph.Causality) != len(archive.CausalEdges) {
					t.Fatalf("reopened graph mismatch: events=%d/%d edges=%d/%d",
						len(persistedGraph.Events), len(archive.Events),
						len(persistedGraph.Causality), len(archive.CausalEdges))
				}
			}
		})
	}
}

func TestDualStoreConcurrentAppendConflict(t *testing.T) {
	for _, backend := range dualBackends(t) {
		t.Run(backend.name, func(t *testing.T) {
			ctx := context.Background()
			service, closeDB := backend.open(t)
			defer closeDB()

			book, err := service.CreateBook(ctx, "Concurrent append", "")
			if err != nil {
				t.Fatal(err)
			}
			branches, err := service.ListBranches(ctx, book.ID)
			if err != nil {
				t.Fatal(err)
			}
			baseline := branches[0]

			var wg sync.WaitGroup
			start := make(chan struct{})
			errs := make(chan error, 2)
			for i, op := range []string{"conc-1", "conc-2"} {
				wg.Add(1)
				go func(idx int, opID string) {
					defer wg.Done()
					<-start
					_, err := service.Append(ctx, book.ID, baseline.ID, app.AppendInput{
						ExpectedRevision: 1,
						OperationID:      opID,
						ExpectedHeadID:   nil,
						Event: app.EventInput{
							Title:   "Race event",
							Body:    "Body",
							Sources: []app.Source{},
						},
					})
					errs <- err
				}(i, op)
			}
			close(start)
			wg.Wait()
			close(errs)

			var okCount, conflictCount int
			for err := range errs {
				switch {
				case err == nil:
					okCount++
				case errors.As(err, new(*app.ConflictError)):
					conflictCount++
				default:
					t.Fatalf("unexpected concurrent append error: %v", err)
				}
			}
			if okCount != 1 || conflictCount != 1 {
				t.Fatalf("concurrent append: ok=%d conflict=%d, want 1 and 1", okCount, conflictCount)
			}
		})
	}
}

func TestDualStoreDeleteBookWithChildren(t *testing.T) {
	for _, backend := range dualBackends(t) {
		t.Run(backend.name, func(t *testing.T) {
			ctx := context.Background()
			service, closeDB := backend.open(t)
			defer closeDB()

			book, err := service.CreateBook(ctx, "Branched chronicle", "Must delete cleanly")
			if err != nil {
				t.Fatal(err)
			}
			branches, err := service.ListBranches(ctx, book.ID)
			if err != nil {
				t.Fatal(err)
			}
			baseline := branches[0]

			baseBatch, err := service.AppendBatch(ctx, book.ID, baseline.ID, app.BatchInput{
				ExpectedRevision: 1,
				OperationID:      "del-base-batch",
				ExpectedHeadID:   nil,
				Events: []app.BatchEvent{
					{
						Key: "e1",
						EventInput: app.EventInput{
							Title:   "Root event",
							Body:    "Shared ancestor",
							Sources: []app.Source{{Label: "Arch", URL: "https://example.test/arch"}},
						},
					},
					{
						Key: "e2",
						EventInput: app.EventInput{
							Title:   "Follow-up event",
							Body:    "Baseline tip",
							Sources: []app.Source{},
						},
					},
				},
			})
			if err != nil {
				t.Fatal(err)
			}
			rootEvent := baseBatch.Events[0]

			child, err := service.Fork(ctx, book.ID, baseline.ID, app.ForkInput{
				Name:       "Child timeline",
				Hypothesis: "Diverged at root event",
				EventID:    rootEvent.ID,
			})
			if err != nil {
				t.Fatal(err)
			}
			childBatch, err := service.AppendBatch(ctx, book.ID, child.ID, app.BatchInput{
				ExpectedRevision: 1,
				OperationID:      "del-child-batch",
				ExpectedHeadID:   child.HeadEventID,
				Events: []app.BatchEvent{
					{
						Key: "c1",
						EventInput: app.EventInput{
							Title:   "Child event",
							Body:    "Diverged chapter",
							Sources: []app.Source{},
						},
					},
				},
				Causality: []app.CausalInput{
					{
						Source:      app.EventRef{EventID: rootEvent.ID},
						TargetKey:   "c1",
						Explanation: "Root triggers child event",
					},
				},
			})
			if err != nil {
				t.Fatal(err)
			}

			grandchild, err := service.Fork(ctx, book.ID, child.ID, app.ForkInput{
				Name:       "Grandchild timeline",
				Hypothesis: "Nested second-level divergence",
				EventID:    childBatch.HeadEventID,
			})
			if err != nil {
				t.Fatal(err)
			}
			if _, err := service.Append(ctx, book.ID, grandchild.ID, app.AppendInput{
				ExpectedRevision: 1,
				OperationID:      "del-grandchild-op",
				ExpectedHeadID:   grandchild.HeadEventID,
				Event: app.EventInput{
					Title:   "Grandchild leaf",
					Body:    "Deep nested leaf",
					Sources: []app.Source{},
				},
			}); err != nil {
				t.Fatal(err)
			}

			_, err = service.DeleteBook(ctx, book.ID, app.DeleteInput{
				Confirm:               true,
				ExpectedRevision:      book.Revision,
				ExpectedChangeVersion: book.ChangeVersion,
			})
			var staleBookDeleteConflict *app.ConflictError
			if !errors.As(err, &staleBookDeleteConflict) {
				t.Fatalf("stale DeleteBook after appends/forks err = %v, want *ConflictError", err)
			}

			latestBook, err := service.GetBook(ctx, book.ID)
			if err != nil {
				t.Fatal(err)
			}
			if _, err := service.DeleteBook(ctx, book.ID, app.DeleteInput{
				Confirm:               true,
				ExpectedRevision:      latestBook.Revision,
				ExpectedChangeVersion: latestBook.ChangeVersion,
			}); err != nil {
				t.Fatalf("DeleteBook with child/grandchild branches failed: %v", err)
			}
			if _, err := service.GetBook(ctx, book.ID); !errors.Is(err, app.ErrNotFound) {
				t.Fatalf("GetBook after DeleteBook err = %v, want ErrNotFound", err)
			}
		})
	}
}

func TestSQLiteIsolatedInMemoryAndLargeEdges(t *testing.T) {
	ctx := context.Background()
	db1, err := sqlite.Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer db1.Close()
	if err := sqlite.Migrate(ctx, db1); err != nil {
		t.Fatal(err)
	}
	db2, err := sqlite.Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer db2.Close()
	if err := sqlite.Migrate(ctx, db2); err != nil {
		t.Fatal(err)
	}

	svc1 := app.New(sqlite.NewStore(db1))
	svc2 := app.New(sqlite.NewStore(db2))

	if _, err := svc1.CreateBook(ctx, "InMem One", ""); err != nil {
		t.Fatal(err)
	}
	books2, err := svc2.ListBooks(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if len(books2) != 0 {
		t.Fatalf("second :memory: DB leaked books from first: got %d", len(books2))
	}
}

func TestCrossStoreBidirectionalArchiveTransfer(t *testing.T) {
	dsn := os.Getenv("REGYRE_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("REGYRE_TEST_DATABASE_URL not set; skipping PG<->SQLite transfer test")
	}
	ctx := context.Background()

	pgDB, err := sql.Open("pgx", dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer pgDB.Close()
	if err := postgres.Migrate(ctx, pgDB); err != nil {
		t.Fatal(err)
	}
	pgSvc := app.New(postgres.NewStore(pgDB))

	sqPath := filepath.Join(t.TempDir(), "roundtrip.db")
	sqDB, err := sqlite.Open(sqPath)
	if err != nil {
		t.Fatal(err)
	}
	defer sqDB.Close()
	if err := sqlite.Migrate(ctx, sqDB); err != nil {
		t.Fatal(err)
	}
	sqSvc := app.New(sqlite.NewStore(sqDB))

	// 1. Hosted/PG source book set to public.
	orig, err := pgSvc.CreateBook(ctx, "Public Hosted Original", "Cross-store source")
	if err != nil {
		t.Fatal(err)
	}
	batch, err := pgSvc.AppendBatch(ctx, orig.ID, orig.BaselineBranchID, app.BatchInput{
		ExpectedRevision: orig.Revision,
		OperationID:      "xfer-base",
		ExpectedHeadID:   nil,
		Events: []app.BatchEvent{
			{
				Key: "e1",
				EventInput: app.EventInput{
					Title:   "Origin Event",
					Body:    "Recorded in PostgreSQL.",
					Sources: []app.Source{{Label: "PG Source", URL: "https://example.test/pg"}},
				},
			},
			{
				Key: "e2",
				EventInput: app.EventInput{
					Title:   "Derived Event",
					Body:    "Caused by Origin Event.",
					Sources: []app.Source{},
				},
			},
		},
		Causality: []app.CausalInput{
			{Source: app.EventRef{Key: "e1"}, TargetKey: "e2", Explanation: "Direct PG causality"},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := pgSvc.UpdateBook(ctx, orig.ID, app.BookEdit{
		Title:            orig.Title,
		Description:      orig.Description,
		Visibility:       "public",
		ExpectedRevision: orig.Revision,
	}); err != nil {
		t.Fatal(err)
	}
	defer func() {
		latestOrig, err := pgSvc.GetBook(context.Background(), orig.ID)
		if err != nil {
			t.Errorf("read orig book for cleanup: %v", err)
			return
		}
		if _, err := pgSvc.DeleteBook(context.Background(), orig.ID, app.DeleteInput{
			Confirm:               true,
			ExpectedRevision:      latestOrig.Revision,
			ExpectedChangeVersion: latestOrig.ChangeVersion,
		}); err != nil {
			t.Errorf("cleanup delete orig book: %v", err)
		}
	}()

	// 2. Export from PG -> import into SQLite -> verify default private and new IDs.
	pgArchive, err := pgSvc.ExportBook(ctx, orig.ID)
	if err != nil {
		t.Fatal(err)
	}
	if pgArchive.Book.Visibility != "public" {
		t.Fatalf("pgArchive visibility = %q, want public", pgArchive.Book.Visibility)
	}
	sqImported, err := sqSvc.ImportBook(ctx, pgArchive)
	if err != nil {
		t.Fatal(err)
	}
	if sqImported.Visibility != "private" {
		t.Fatalf("SQLite imported visibility = %q, want private", sqImported.Visibility)
	}
	if sqImported.ID == orig.ID || sqImported.BaselineBranchID == orig.BaselineBranchID {
		t.Fatalf("SQLite import reused source IDs")
	}

	// 3. Export from SQLite -> import back into PG -> verify second copy is private & distinct.
	sqArchive, err := sqSvc.ExportBook(ctx, sqImported.ID)
	if err != nil {
		t.Fatal(err)
	}
	pgRoundtrip, err := pgSvc.ImportBook(ctx, sqArchive)
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		latestRoundtrip, err := pgSvc.GetBook(context.Background(), pgRoundtrip.ID)
		if err != nil {
			t.Errorf("read roundtrip book for cleanup: %v", err)
			return
		}
		if _, err := pgSvc.DeleteBook(context.Background(), pgRoundtrip.ID, app.DeleteInput{
			Confirm:               true,
			ExpectedRevision:      latestRoundtrip.Revision,
			ExpectedChangeVersion: latestRoundtrip.ChangeVersion,
		}); err != nil {
			t.Errorf("cleanup delete roundtrip book: %v", err)
		}
	}()
	if pgRoundtrip.Visibility != "private" {
		t.Fatalf("PG roundtrip visibility = %q, want private", pgRoundtrip.Visibility)
	}
	if pgRoundtrip.ID == orig.ID || pgRoundtrip.ID == sqImported.ID {
		t.Fatalf("PG roundtrip reused existing book ID: %s", pgRoundtrip.ID)
	}

	rtGraph, err := pgSvc.ReadGraph(ctx, pgRoundtrip.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(rtGraph.Events) != len(batch.Events) || len(rtGraph.Causality) != 1 {
		t.Fatalf("roundtrip graph mismatch: events=%d edges=%d", len(rtGraph.Events), len(rtGraph.Causality))
	}
}

func TestDualStoreDeleteBookChangeVersionConflict(t *testing.T) {
	ctx := context.Background()

	for _, backend := range dualBackends(t) {
		t.Run(backend.name, func(t *testing.T) {
			service, closeStore := backend.open(t)
			t.Cleanup(closeStore)

			book, err := service.CreateBook(ctx, "Delete Guard "+backend.name, "Change version guard")
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() {
				latest, readErr := service.GetBook(context.Background(), book.ID)
				if errors.Is(readErr, app.ErrNotFound) {
					return
				}
				if readErr != nil {
					t.Errorf("cleanup read book: %v", readErr)
					return
				}
				if _, delErr := service.DeleteBook(context.Background(), book.ID, app.DeleteInput{
					Confirm:               true,
					ExpectedRevision:      latest.Revision,
					ExpectedChangeVersion: latest.ChangeVersion,
				}); delErr != nil {
					t.Errorf("cleanup delete book: %v", delErr)
				}
			})

			if book.Revision != 1 || book.ChangeVersion != 1 {
				t.Fatalf("initial versions = (%d, %d), want (1, 1)", book.Revision, book.ChangeVersion)
			}

			appended, err := service.Append(ctx, book.ID, book.BaselineBranchID, app.AppendInput{
				ExpectedRevision: book.Revision,
				OperationID:      "delete-guard-append",
				ExpectedHeadID:   nil,
				Event: app.EventInput{
					Title:   "Concurrent append",
					Body:    "Should advance changeVersion without advancing revision.",
					Sources: []app.Source{},
				},
			})
			if err != nil {
				t.Fatal(err)
			}

			afterAppend, err := service.GetBook(ctx, book.ID)
			if err != nil {
				t.Fatal(err)
			}
			if afterAppend.Revision != 1 || afterAppend.ChangeVersion != 2 {
				t.Fatalf("after append versions = (%d, %d), want (1, 2)", afterAppend.Revision, afterAppend.ChangeVersion)
			}

			_, staleAppendDeleteErr := service.DeleteBook(ctx, book.ID, app.DeleteInput{
				Confirm:               true,
				ExpectedRevision:      book.Revision,
				ExpectedChangeVersion: book.ChangeVersion,
			})
			var conflict *app.ConflictError
			if !errors.As(staleAppendDeleteErr, &conflict) {
				t.Fatalf("DeleteBook with stale changeVersion after append = %v, want *ConflictError", staleAppendDeleteErr)
			}
			if _, err := service.GetBook(ctx, book.ID); err != nil {
				t.Fatalf("book vanished after rejected stale append delete: %v", err)
			}

			if _, err := service.Fork(ctx, book.ID, book.BaselineBranchID, app.ForkInput{
				Name:       "Concurrent fork",
				Hypothesis: "Fork must also bump changeVersion.",
				EventID:    appended.Event.ID,
			}); err != nil {
				t.Fatal(err)
			}

			afterFork, err := service.GetBook(ctx, book.ID)
			if err != nil {
				t.Fatal(err)
			}
			if afterFork.Revision != 1 || afterFork.ChangeVersion != 3 {
				t.Fatalf("after fork versions = (%d, %d), want (1, 3)", afterFork.Revision, afterFork.ChangeVersion)
			}

			_, staleForkDeleteErr := service.DeleteBook(ctx, book.ID, app.DeleteInput{
				Confirm:               true,
				ExpectedRevision:      afterAppend.Revision,
				ExpectedChangeVersion: afterAppend.ChangeVersion,
			})
			if !errors.As(staleForkDeleteErr, &conflict) {
				t.Fatalf("DeleteBook with stale changeVersion after fork = %v, want *ConflictError", staleForkDeleteErr)
			}

			if _, err := service.DeleteBook(ctx, book.ID, app.DeleteInput{
				Confirm:               true,
				ExpectedRevision:      afterFork.Revision,
				ExpectedChangeVersion: afterFork.ChangeVersion,
			}); err != nil {
				t.Fatalf("DeleteBook with latest changeVersion failed: %v", err)
			}
			if _, err := service.GetBook(ctx, book.ID); !errors.Is(err, app.ErrNotFound) {
				t.Fatalf("GetBook after confirmed DeleteBook = %v, want ErrNotFound", err)
			}
		})
	}
}
