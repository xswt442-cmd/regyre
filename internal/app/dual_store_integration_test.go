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
