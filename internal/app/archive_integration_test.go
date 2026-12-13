package app_test

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"os"
	"reflect"
	"sort"
	"strings"
	"testing"
	"time"

	_ "github.com/jackc/pgx/v5/stdlib"
	"github.com/xswt442-cmd/regyre/internal/app"
	"github.com/xswt442-cmd/regyre/internal/store/postgres"
)

func TestBookArchivePostgresRoundTrip(t *testing.T) {
	dsn := os.Getenv("REGYRE_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("REGYRE_TEST_DATABASE_URL is not set")
	}

	db, err := sql.Open("pgx", dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()
	if err := postgres.Migrate(ctx, db); err != nil {
		t.Fatal(err)
	}

	service := app.New(postgres.NewStore(db))
	book, err := service.CreateBook(ctx, "Archive source", "Multi-branch archive")
	if err != nil {
		t.Fatal(err)
	}
	branches, err := service.ListBranches(ctx, book.ID)
	if err != nil {
		t.Fatal(err)
	}
	baseline := branches[0]

	eventA := appendArchiveEvent(t, ctx, service, book.ID, baseline.ID, "archive-a", nil, app.EventInput{
		Title:       "A",
		Body:        "Project established",
		DisplayTime: "1840",
		Sources: []app.Source{{
			Label: "Project archive",
			URL:   "https://example.test/project",
		}},
	})
	batch, err := service.AppendBatch(ctx, book.ID, baseline.ID, app.BatchInput{
		ExpectedRevision: 1,
		OperationID:      "archive-batch",
		ExpectedHeadID:   &eventA.Event.ID,
		Events: []app.BatchEvent{
			{
				Key: "b",
				EventInput: app.EventInput{
					Title: "B",
					Body:  "Interface proposal",
					Sources: []app.Source{{
						Label: "Design note",
						URL:   "https://example.test/design",
					}},
				},
			},
			{Key: "c", EventInput: app.EventInput{Title: "C", Body: "Interface published"}},
		},
		Causality: []app.CausalInput{
			{
				Source:      app.EventRef{EventID: eventA.Event.ID},
				TargetKey:   "b",
				Explanation: "The project premise shaped the proposal",
			},
			{
				Source:      app.EventRef{Key: "b"},
				TargetKey:   "c",
				Explanation: "The proposal enabled publication",
			},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	eventB := batch.Events[0]
	eventC := batch.Events[1]

	fork, err := service.Fork(ctx, book.ID, baseline.ID, app.ForkInput{
		Name:       "Delayed interface",
		Hypothesis: "What if the interface were delayed?",
		EventID:    eventB.ID,
	})
	if err != nil {
		t.Fatal(err)
	}
	_, err = service.AppendBatch(ctx, book.ID, fork.ID, app.BatchInput{
		ExpectedRevision: 1,
		OperationID:      "archive-fork-batch",
		ExpectedHeadID:   &eventB.ID,
		Events: []app.BatchEvent{
			{
				Key: "d",
				EventInput: app.EventInput{
					Title: "D",
					Body:  "Community extension",
					Sources: []app.Source{{
						Label: "Community archive",
						URL:   "https://example.test/community",
					}},
				},
			},
			{Key: "e", EventInput: app.EventInput{Title: "E", Body: "Upstream adoption"}},
		},
		Causality: []app.CausalInput{
			{
				Source:      app.EventRef{EventID: eventB.ID},
				TargetKey:   "d",
				Explanation: "The proposal invited community work",
			},
			{
				Source:      app.EventRef{Key: "d"},
				TargetKey:   "e",
				Explanation: "Community work informed adoption",
			},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	appendArchiveEvent(t, ctx, service, book.ID, baseline.ID, "archive-f", &eventC.ID, app.EventInput{
		Title: "F",
		Body:  "Baseline continued",
	})

	sourceArchive, err := service.ExportBook(ctx, book.ID)
	if err != nil {
		t.Fatal(err)
	}
	if sourceArchive.FormatVersion != app.BookArchiveFormatVersion ||
		sourceArchive.Book.Visibility != "private" ||
		len(sourceArchive.Branches) != 2 ||
		len(sourceArchive.Events) != 6 ||
		len(sourceArchive.CausalEdges) != 4 {
		t.Fatalf("unexpected source archive: %+v", sourceArchive)
	}
	if !sourceArchive.Branches[0].Baseline ||
		sourceArchive.Branches[1].ParentBranchID == nil ||
		*sourceArchive.Branches[1].ParentBranchID != sourceArchive.Branches[0].ID {
		t.Fatalf("archive branch order = %+v", sourceArchive.Branches)
	}
	markdown := sourceArchive.Markdown()
	for _, expected := range []string{
		"Archive source",
		"What if the interface were delayed?",
		"Community work informed adoption",
		"https://example.test/community",
	} {
		if !strings.Contains(markdown, expected) {
			t.Fatalf("Markdown missing %q:\n%s", expected, markdown)
		}
	}

	sourceArchive.Book.Visibility = "public"
	firstImported, err := service.ImportBook(ctx, sourceArchive)
	if err != nil {
		t.Fatal(err)
	}
	secondImported, err := service.ImportBook(ctx, sourceArchive)
	if err != nil {
		t.Fatal(err)
	}
	if firstImported.ID == book.ID || secondImported.ID == book.ID || firstImported.ID == secondImported.ID {
		t.Fatalf(
			"import IDs are not independent: source=%s first=%s second=%s",
			book.ID,
			firstImported.ID,
			secondImported.ID,
		)
	}

	firstArchive, err := service.ExportBook(ctx, firstImported.ID)
	if err != nil {
		t.Fatal(err)
	}
	secondArchive, err := service.ExportBook(ctx, secondImported.ID)
	if err != nil {
		t.Fatal(err)
	}
	if firstArchive.Book.Visibility != "private" || secondArchive.Book.Visibility != "private" {
		t.Fatalf(
			"imported visibility = %q, %q, want private",
			firstArchive.Book.Visibility,
			secondArchive.Book.Visibility,
		)
	}
	requireArchiveEquivalent(t, sourceArchive, firstArchive)
	requireArchiveEquivalent(t, sourceArchive, secondArchive)
	requireArchiveIDsDisjoint(t, sourceArchive, firstArchive)
	requireArchiveIDsDisjoint(t, sourceArchive, secondArchive)
	requireArchiveIDsDisjoint(t, firstArchive, secondArchive)

	firstBranches, err := service.ListBranches(ctx, firstImported.ID)
	if err != nil {
		t.Fatal(err)
	}
	_, err = service.Append(ctx, firstImported.ID, firstBranches[0].ID, app.AppendInput{
		ExpectedRevision: 1,
		OperationID:      "archive-import-independent",
		ExpectedHeadID:   firstBranches[0].HeadEventID,
		Event:            app.EventInput{Title: "G", Body: "Only the first import changes"},
	})
	if err != nil {
		t.Fatal(err)
	}

	unchangedSecond, err := service.ExportBook(ctx, secondImported.ID)
	if err != nil {
		t.Fatal(err)
	}
	unchangedSource, err := service.ExportBook(ctx, book.ID)
	if err != nil {
		t.Fatal(err)
	}
	requireArchiveEquivalent(t, secondArchive, unchangedSecond)
	requireArchiveEquivalent(t, sourceArchive, unchangedSource)

	beforeCount := archiveBookCount(t, ctx, db)
	invalidArchives := []struct {
		name    string
		archive app.BookArchive
	}{
		{
			name: "bad version",
			archive: func() app.BookArchive {
				archive := cloneBookArchive(t, sourceArchive)
				archive.FormatVersion = "regyre.book.v2"
				return archive
			}(),
		},
		{
			name: "missing predecessor",
			archive: func() app.BookArchive {
				archive := cloneBookArchive(t, sourceArchive)
				missing := "00000000-0000-0000-0000-000000000000"
				archive.Events[0].PredecessorID = &missing
				return archive
			}(),
		},
		{
			name: "predecessor cycle",
			archive: func() app.BookArchive {
				archive := cloneBookArchive(t, sourceArchive)
				lastEventID := archive.Events[len(archive.Events)-1].ID
				archive.Events[0].PredecessorID = &lastEventID
				return archive
			}(),
		},
		{
			name: "nil events",
			archive: func() app.BookArchive {
				archive := cloneBookArchive(t, sourceArchive)
				archive.Events = nil
				return archive
			}(),
		},
		{
			name: "nil causalEdges",
			archive: func() app.BookArchive {
				archive := cloneBookArchive(t, sourceArchive)
				archive.CausalEdges = nil
				return archive
			}(),
		},
		{
			name: "nil event sources",
			archive: func() app.BookArchive {
				archive := cloneBookArchive(t, sourceArchive)
				archive.Events[0].Sources = nil
				return archive
			}(),
		},
	}
	for _, testCase := range invalidArchives {
		t.Run(testCase.name, func(t *testing.T) {
			_, importErr := service.ImportBook(ctx, testCase.archive)
			if !errors.Is(importErr, app.ErrInvalid) {
				t.Fatalf("ImportBook error = %v, want ErrInvalid", importErr)
			}
			if afterCount := archiveBookCount(t, ctx, db); afterCount != beforeCount {
				t.Fatalf("book count = %d, want %d after rejected import", afterCount, beforeCount)
			}
		})
	}
}

func appendArchiveEvent(
	t *testing.T,
	ctx context.Context,
	service *app.Service,
	bookID, branchID, operationID string,
	expectedHeadID *string,
	input app.EventInput,
) app.AppendResult {
	t.Helper()
	result, err := service.Append(ctx, bookID, branchID, app.AppendInput{
		ExpectedRevision: 1,
		OperationID:      operationID,
		ExpectedHeadID:   expectedHeadID,
		Event:            input,
	})
	if err != nil {
		t.Fatal(err)
	}
	return result
}

func cloneBookArchive(t *testing.T, archive app.BookArchive) app.BookArchive {
	t.Helper()
	encoded, err := json.Marshal(archive)
	if err != nil {
		t.Fatal(err)
	}
	var clone app.BookArchive
	if err := json.Unmarshal(encoded, &clone); err != nil {
		t.Fatal(err)
	}
	return clone
}

func archiveBookCount(t *testing.T, ctx context.Context, db *sql.DB) int {
	t.Helper()
	var count int
	if err := db.QueryRowContext(ctx, "SELECT count(*) FROM books").Scan(&count); err != nil {
		t.Fatal(err)
	}
	return count
}

type archiveBranchShape struct {
	Name       string
	Baseline   bool
	ParentName string
	ForkTitle  string
	HeadTitle  string
	Hypothesis string
}

type archiveEventShape struct {
	Title            string
	Body             string
	DisplayTime      string
	Kind             string
	BranchName       string
	PredecessorTitle string
	Sources          []app.Source
}

type archiveCausalShape struct {
	SourceTitle string
	TargetTitle string
	Explanation string
}

func requireArchiveEquivalent(t *testing.T, want, got app.BookArchive) {
	t.Helper()
	if want.Book.Title != got.Book.Title ||
		want.Book.Description != got.Book.Description ||
		got.Book.Visibility != "private" {
		t.Fatalf("archive book mismatch:\nwant: %+v\ngot: %+v", want.Book, got.Book)
	}

	wantBranchNames := make(map[string]string, len(want.Branches))
	gotBranchNames := make(map[string]string, len(got.Branches))
	for _, branch := range want.Branches {
		wantBranchNames[branch.ID] = branch.Name
	}
	for _, branch := range got.Branches {
		gotBranchNames[branch.ID] = branch.Name
	}
	wantEventTitles := make(map[string]string, len(want.Events))
	gotEventTitles := make(map[string]string, len(got.Events))
	for _, event := range want.Events {
		wantEventTitles[event.ID] = event.Title
	}
	for _, event := range got.Events {
		gotEventTitles[event.ID] = event.Title
	}

	wantBranches := make([]archiveBranchShape, 0, len(want.Branches))
	for _, branch := range want.Branches {
		shape := archiveBranchShape{
			Name:       branch.Name,
			Baseline:   branch.Baseline,
			Hypothesis: branch.Hypothesis,
		}
		if branch.ParentBranchID != nil {
			shape.ParentName = wantBranchNames[*branch.ParentBranchID]
		}
		if branch.ForkEventID != nil {
			shape.ForkTitle = wantEventTitles[*branch.ForkEventID]
		}
		if branch.HeadEventID != nil {
			shape.HeadTitle = wantEventTitles[*branch.HeadEventID]
		}
		wantBranches = append(wantBranches, shape)
	}
	gotBranches := make([]archiveBranchShape, 0, len(got.Branches))
	for _, branch := range got.Branches {
		shape := archiveBranchShape{
			Name:       branch.Name,
			Baseline:   branch.Baseline,
			Hypothesis: branch.Hypothesis,
		}
		if branch.ParentBranchID != nil {
			shape.ParentName = gotBranchNames[*branch.ParentBranchID]
		}
		if branch.ForkEventID != nil {
			shape.ForkTitle = gotEventTitles[*branch.ForkEventID]
		}
		if branch.HeadEventID != nil {
			shape.HeadTitle = gotEventTitles[*branch.HeadEventID]
		}
		gotBranches = append(gotBranches, shape)
	}
	sortArchiveBranchShapes(wantBranches)
	sortArchiveBranchShapes(gotBranches)
	if !reflect.DeepEqual(gotBranches, wantBranches) {
		t.Fatalf("archive branches mismatch:\nwant: %+v\ngot: %+v", wantBranches, gotBranches)
	}

	wantEvents := make([]archiveEventShape, 0, len(want.Events))
	for _, event := range want.Events {
		shape := archiveEventShape{
			Title:       event.Title,
			Body:        event.Body,
			DisplayTime: event.DisplayTime,
			Kind:        event.Kind,
			BranchName:  wantBranchNames[event.BranchID],
			Sources:     event.Sources,
		}
		if event.PredecessorID != nil {
			shape.PredecessorTitle = wantEventTitles[*event.PredecessorID]
		}
		wantEvents = append(wantEvents, shape)
	}
	gotEvents := make([]archiveEventShape, 0, len(got.Events))
	for _, event := range got.Events {
		shape := archiveEventShape{
			Title:       event.Title,
			Body:        event.Body,
			DisplayTime: event.DisplayTime,
			Kind:        event.Kind,
			BranchName:  gotBranchNames[event.BranchID],
			Sources:     event.Sources,
		}
		if event.PredecessorID != nil {
			shape.PredecessorTitle = gotEventTitles[*event.PredecessorID]
		}
		gotEvents = append(gotEvents, shape)
	}
	sortArchiveEventShapes(wantEvents)
	sortArchiveEventShapes(gotEvents)
	if !reflect.DeepEqual(gotEvents, wantEvents) {
		t.Fatalf("archive events mismatch:\nwant: %+v\ngot: %+v", wantEvents, gotEvents)
	}

	wantCausality := make([]archiveCausalShape, 0, len(want.CausalEdges))
	for _, edge := range want.CausalEdges {
		wantCausality = append(wantCausality, archiveCausalShape{
			SourceTitle: wantEventTitles[edge.SourceEventID],
			TargetTitle: wantEventTitles[edge.TargetEventID],
			Explanation: edge.Explanation,
		})
	}
	gotCausality := make([]archiveCausalShape, 0, len(got.CausalEdges))
	for _, edge := range got.CausalEdges {
		gotCausality = append(gotCausality, archiveCausalShape{
			SourceTitle: gotEventTitles[edge.SourceEventID],
			TargetTitle: gotEventTitles[edge.TargetEventID],
			Explanation: edge.Explanation,
		})
	}
	sortArchiveCausalShapes(wantCausality)
	sortArchiveCausalShapes(gotCausality)
	if !reflect.DeepEqual(gotCausality, wantCausality) {
		t.Fatalf("archive causality mismatch:\nwant: %+v\ngot: %+v", wantCausality, gotCausality)
	}
}

func requireArchiveIDsDisjoint(t *testing.T, left, right app.BookArchive) {
	t.Helper()
	leftIDs := make(map[string]struct{})
	leftIDs[left.Book.ID] = struct{}{}
	for _, branch := range left.Branches {
		leftIDs[branch.ID] = struct{}{}
	}
	for _, event := range left.Events {
		leftIDs[event.ID] = struct{}{}
	}

	rightIDs := []string{right.Book.ID}
	for _, branch := range right.Branches {
		rightIDs = append(rightIDs, branch.ID)
	}
	for _, event := range right.Events {
		rightIDs = append(rightIDs, event.ID)
	}
	for _, id := range rightIDs {
		if _, exists := leftIDs[id]; exists {
			t.Fatalf("archive ID %s was not remapped", id)
		}
	}
}

func sortArchiveBranchShapes(shapes []archiveBranchShape) {
	sort.Slice(shapes, func(left, right int) bool {
		return shapes[left].Name < shapes[right].Name
	})
}

func sortArchiveEventShapes(shapes []archiveEventShape) {
	sort.Slice(shapes, func(left, right int) bool {
		return shapes[left].Title < shapes[right].Title
	})
}

func sortArchiveCausalShapes(shapes []archiveCausalShape) {
	sort.Slice(shapes, func(left, right int) bool {
		if shapes[left].SourceTitle == shapes[right].SourceTitle {
			return shapes[left].TargetTitle < shapes[right].TargetTitle
		}
		return shapes[left].SourceTitle < shapes[right].SourceTitle
	})
}
