package app_test

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/xswt442-cmd/regyre/internal/app"
	"github.com/xswt442-cmd/regyre/internal/store/sqlite"
)

func TestArchiveMarkdownEscapingAndDisambiguation(t *testing.T) {
	bookID := uuid.NewString()
	baselineID := uuid.NewString()
	event1ID := "11111111-1111-4111-8111-111111111111"
	event2ID := "22222222-2222-4222-8222-222222222222"

	archive := app.BookArchive{
		FormatVersion: app.BookArchiveFormatVersion,
		Book: app.ArchiveBook{
			ID:               bookID,
			Title:            "Title line 1\nTitle line 2",
			Description:      "Body paragraph.",
			BaselineBranchID: baselineID,
			Visibility:       "private",
		},
		Branches: []app.Branch{
			{
				ID:          baselineID,
				BookID:      bookID,
				Name:        "Baseline\nBranch",
				HeadEventID: &event2ID,
				Baseline:    true,
			},
		},
		Events: []app.Event{
			{
				ID:          event1ID,
				BranchID:    baselineID,
				Title:       "Shared Title\nLine",
				Body:        "First event body",
				DisplayTime: "Year 1\nSpring",
				Kind:        "baseline",
				Sources: []app.Source{
					{
						Label: "Wiki [Archive]\nNote",
						URL:   "https://en.wikipedia.org/wiki/Rome_(city) extra",
					},
				},
			},
			{
				ID:            event2ID,
				BranchID:      baselineID,
				PredecessorID: &event1ID,
				Title:         "Shared Title\nLine",
				Body:          "Second event body",
				Kind:          "baseline",
				Sources: []app.Source{
					{Label: "Archival\nRecord"},
				},
			},
		},
		CausalEdges: []app.CausalEdge{
			{
				SourceEventID: event1ID,
				TargetEventID: event2ID,
				Explanation:   "Causal\nreason",
			},
		},
	}

	markdown := archive.Markdown()
	for _, want := range []string{
		"# Title line 1 Title line 2\n",
		"## 基线分支：Baseline Branch\n",
		"- 展示时间：Year 1 Spring\n",
		"Causal reason\n",
		"### Shared Title Line (`11111111`)\n",
		"### Shared Title Line (`22222222`)\n",
		`- [Wiki \[Archive\] Note](https://en.wikipedia.org/wiki/Rome_\(city\)%20extra)` + "\n",
		"- Archival Record\n",
	} {
		if !strings.Contains(markdown, want) {
			t.Fatalf("Markdown missing %q:\n%s", want, markdown)
		}
	}
}

func TestArchiveLargeImportAndCausalEdgesSQLite(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()

	db, err := sqlite.Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := sqlite.Migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	service := app.New(sqlite.NewStore(db))

	const n = 1000
	bookID := uuid.NewString()
	baselineID := uuid.NewString()
	events := make([]app.Event, n)
	edges := make([]app.CausalEdge, 0, n-1)
	var prevID *string
	for i := 0; i < n; i++ {
		id := uuid.NewString()
		events[i] = app.Event{
			ID:            id,
			BranchID:      baselineID,
			PredecessorID: prevID,
			Title:         fmt.Sprintf("Event %04d", i),
			Body:          fmt.Sprintf("Recorded detail %d", i),
			Kind:          "baseline",
			Sources:       []app.Source{{Label: "Ledger", URL: "https://example.test/ledger"}},
		}
		if prevID != nil {
			edges = append(edges, app.CausalEdge{
				SourceEventID: *prevID,
				TargetEventID: id,
				Explanation:   "sequential causation",
			})
		}
		idCopy := id
		prevID = &idCopy
	}

	archive := app.BookArchive{
		FormatVersion: app.BookArchiveFormatVersion,
		Book: app.ArchiveBook{
			ID:               bookID,
			Title:            "Large Chronicle",
			Description:      "Linear scalability check",
			BaselineBranchID: baselineID,
			Visibility:       "private",
		},
		Branches: []app.Branch{
			{
				ID:          baselineID,
				BookID:      bookID,
				Name:        "Baseline",
				HeadEventID: prevID,
				Baseline:    true,
			},
		},
		Events:      events,
		CausalEdges: edges,
	}

	imported, err := service.ImportBook(ctx, archive)
	if err != nil {
		t.Fatalf("ImportBook(%d events) failed: %v", n, err)
	}
	graph, err := service.ReadGraph(ctx, strings.ToUpper(imported.ID))
	if err != nil {
		t.Fatalf("ReadGraph(uppercase UUID) failed: %v", err)
	}
	if len(graph.Events) != n || len(graph.Causality) != n-1 {
		t.Fatalf("ReadGraph counts = (%d events, %d edges), want (%d, %d)", len(graph.Events), len(graph.Causality), n, n-1)
	}
}

func TestRejectsHostlessSourceURL(t *testing.T) {
	ctx := context.Background()
	db, err := sqlite.Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := sqlite.Migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	service := app.New(sqlite.NewStore(db))
	book, err := service.CreateBook(ctx, "Source URL check", "")
	if err != nil {
		t.Fatal(err)
	}
	_, err = service.Append(ctx, book.ID, book.BaselineBranchID, app.AppendInput{
		ExpectedRevision: book.Revision,
		OperationID:      "hostless-url-op",
		Event: app.EventInput{
			Title: "Invalid URL",
			Body:  "Has no hostname",
			Sources: []app.Source{
				{Label: "Broken", URL: "https://:443/path"},
			},
		},
	})
	if !errors.Is(err, app.ErrInvalid) {
		t.Fatalf("Append with hostless URL err = %v, want ErrInvalid", err)
	}
}
