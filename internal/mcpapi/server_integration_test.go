package mcpapi_test

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"os"
	"strings"
	"testing"
	"time"

	_ "github.com/jackc/pgx/v5/stdlib"
	"github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/xswt442-cmd/regyre/internal/app"
	"github.com/xswt442-cmd/regyre/internal/mcpapi"
	"github.com/xswt442-cmd/regyre/internal/store/postgres"
)

func TestMCPPostgresWorkflow(t *testing.T) {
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

	origin := "http://127.0.0.1:8080"
	session := connect(t, mcpapi.NewServer(app.New(postgres.NewStore(db)), origin))
	title := fmt.Sprintf("MCP workflow %d", time.Now().UnixNano())

	created := callTool(t, ctx, session, "create_book", map[string]any{
		"title":       title,
		"description": "MCP integration",
	})
	book := object(t, created, "book")
	bookID := stringValue(t, book, "id")
	baselineBranchID := stringValue(t, book, "baselineBranchId")
	if readerURL := stringValue(t, created, "readerUrl"); readerURL == "" {
		t.Fatal("create_book readerUrl is empty")
	}

	listedBooks := callTool(t, ctx, session, "list_books", nil)
	books := array(t, listedBooks, "books")
	if len(books) == 0 {
		t.Fatal("list_books returned no books")
	}
	listedBook := books[0].(map[string]any)
	if readerURL := stringValue(t, listedBook, "readerUrl"); readerURL == "" ||
		!strings.Contains(readerURL, "branch="+stringValue(t, listedBook, "baselineBranchId")) {
		t.Fatalf("list_books readerUrl = %q", readerURL)
	}

	branchesOutput := callTool(t, ctx, session, "list_branches", map[string]any{
		"bookId": bookID,
	})
	branches := array(t, branchesOutput, "branches")
	if len(branches) == 0 || stringValue(t, branches[0].(map[string]any), "id") != baselineBranchID {
		t.Fatalf("baseline branches = %#v", branches)
	}

	appended := callTool(t, ctx, session, "append_events", map[string]any{
		"bookId":           bookID,
		"branchId":         baselineBranchID,
		"operationId":      "mcp-baseline-a-b",
		"expectedRevision": 1,
		"expectedHeadId":   nil,
		"events": []any{
			map[string]any{
				"key":   "a",
				"title": "Event A",
				"body":  "Baseline event A",
				"sources": []any{
					map[string]any{"label": "Archive", "url": "https://example.test/archive"},
				},
			},
			map[string]any{
				"key":     "b",
				"title":   "Event B",
				"body":    "Baseline event B",
				"sources": []any{},
			},
		},
		"causality": []any{
			map[string]any{
				"source":      map[string]any{"key": "a"},
				"targetKey":   "b",
				"explanation": "B uses evidence from A",
			},
		},
	})
	eventIDs := object(t, appended, "eventIds")
	eventA := stringValue(t, eventIDs, "a")
	eventB := stringValue(t, eventIDs, "b")
	headEventID := stringValue(t, appended, "headEventId")
	if eventA == "" || eventB == "" || headEventID != eventB {
		t.Fatalf("append event IDs = %#v, head = %s", eventIDs, headEventID)
	}
	eventURLs := object(t, appended, "eventUrls")
	if stringValue(t, eventURLs, eventA) == "" || stringValue(t, eventURLs, eventB) == "" {
		t.Fatalf("append eventUrls = %#v", eventURLs)
	}

	forked := callTool(t, ctx, session, "fork_branch", map[string]any{
		"bookId":         bookID,
		"parentBranchId": baselineBranchID,
		"eventId":        eventA,
		"name":           "Alternate A",
		"hypothesis":     "A develops independently",
	})
	fork := object(t, forked, "branch")
	forkBranchID := stringValue(t, fork, "id")
	if stringValue(t, fork, "parentBranchId") != baselineBranchID {
		t.Fatalf("fork = %#v", fork)
	}
	if readerURL := stringValue(t, forked, "readerUrl"); readerURL == "" {
		t.Fatal("fork_branch readerUrl is empty")
	}

	firstPage := callTool(t, ctx, session, "read_context", map[string]any{
		"bookId":   bookID,
		"branchId": baselineBranchID,
		"limit":    1,
	})
	snapshotHeadID := stringValue(t, firstPage, "snapshotHeadId")
	nextAfterEventID := stringValue(t, firstPage, "nextAfterEventId")
	if snapshotHeadID != eventB || nextAfterEventID != eventA {
		t.Fatalf("first page snapshot=%s next=%s", snapshotHeadID, nextAfterEventID)
	}
	if readerURL := stringValue(t, firstPage, "readerUrl"); readerURL == "" {
		t.Fatal("read_context readerUrl is empty")
	}

	secondPage := callTool(t, ctx, session, "read_context", map[string]any{
		"bookId":           bookID,
		"branchId":         baselineBranchID,
		"expectedRevision": firstPage["revision"],
		"snapshotHeadId":   snapshotHeadID,
		"afterEventId":     nextAfterEventID,
		"limit":            1,
	})
	secondEvents := array(t, secondPage, "events")
	if len(secondEvents) != 1 || stringValue(t, secondEvents[0].(map[string]any), "id") != eventB {
		t.Fatalf("second page events = %#v", secondEvents)
	}

	selected := callTool(t, ctx, session, "read_context", map[string]any{
		"bookId":   bookID,
		"branchId": baselineBranchID,
		"eventId":  eventA,
	})
	selectedEvent := object(t, selected, "selectedEvent")
	if stringValue(t, selectedEvent, "id") != eventA {
		t.Fatalf("selected event = %#v", selectedEvent)
	}

	forkContext := callTool(t, ctx, session, "read_context", map[string]any{
		"bookId":   bookID,
		"branchId": forkBranchID,
	})
	forkEvents := array(t, forkContext, "events")
	if len(forkEvents) != 1 || stringValue(t, forkEvents[0].(map[string]any), "id") != eventA {
		t.Fatalf("fork context events = %#v", forkEvents)
	}

	conflict := callToolResult(t, ctx, session, "append_events", map[string]any{
		"bookId":           bookID,
		"branchId":         baselineBranchID,
		"operationId":      "mcp-stale-head",
		"expectedRevision": 1,
		"expectedHeadId":   nil,
		"events": []any{
			map[string]any{
				"key": "c", "title": "Event C", "body": "Stale write", "sources": []any{},
			},
		},
	})
	if !conflict.IsError {
		t.Fatal("stale append IsError = false")
	}
	conflictOutput := structured(t, conflict)
	if conflictOutput["code"] != "conflict" ||
		stringValue(t, conflictOutput, "currentHeadId") != eventB ||
		numberValue(t, conflictOutput, "currentRevision").String() != "1" {
		t.Fatalf("conflict output = %#v", conflictOutput)
	}

	invalidLimit := callToolResult(t, ctx, session, "read_context", map[string]any{
		"bookId":   bookID,
		"branchId": baselineBranchID,
		"limit":    0,
	})
	if !invalidLimit.IsError || structured(t, invalidLimit)["code"] != "invalid" {
		t.Fatalf("limit zero output = %#v", structured(t, invalidLimit))
	}

	emptyBook := callTool(t, ctx, session, "create_book", map[string]any{
		"title": title + " empty",
	})
	emptyBookRecord := object(t, emptyBook, "book")
	emptyConflict := callToolResult(t, ctx, session, "append_events", map[string]any{
		"bookId":           stringValue(t, emptyBookRecord, "id"),
		"branchId":         stringValue(t, emptyBookRecord, "baselineBranchId"),
		"operationId":      "mcp-empty-head-conflict",
		"expectedRevision": 1,
		"expectedHeadId":   eventB,
		"events": []any{
			map[string]any{
				"key": "d", "title": "Event D", "body": "Conflicting empty head", "sources": []any{},
			},
		},
	})
	if !emptyConflict.IsError {
		t.Fatal("empty-head conflict IsError = false")
	}
	emptyConflictOutput := structured(t, emptyConflict)
	if emptyConflictOutput["code"] != "conflict" {
		t.Fatalf("empty-head conflict = %#v", emptyConflictOutput)
	}
	if currentHeadID, exists := emptyConflictOutput["currentHeadId"]; !exists || currentHeadID != nil {
		t.Fatalf("empty-head currentHeadId = %#v, present=%v", currentHeadID, exists)
	}

	exported := callTool(t, ctx, session, "export_book", map[string]any{"bookId": bookID, "format": "json"})
	archive := object(t, exported, "archive")
	for _, visibility := range []string{"public", ""} {
		metadata := object(t, archive, "book")
		if visibility == "" {
			delete(metadata, "visibility")
		} else {
			metadata["visibility"] = visibility
		}
		imported := callTool(t, ctx, session, "import_book", map[string]any{"archive": archive})
		copyBook := object(t, imported, "book")
		copyID := stringValue(t, copyBook, "id")
		publish, publishErr := session.CallTool(ctx, &mcp.CallToolParams{
			Name: "update_book", Arguments: map[string]any{
				"bookId": copyID, "title": title, "description": "MCP integration",
				"expectedRevision": copyBook["revision"], "visibility": "public",
			},
		})
		if publishErr == nil && !publish.IsError {
			t.Fatal("MCP accepted a visibility change")
		}
		if copyID == bookID || !strings.Contains(stringValue(t, imported, "readerUrl"), copyID) {
			t.Fatal("import did not provide an independent reading link")
		}
		copyExport := callTool(t, ctx, session, "export_book", map[string]any{"bookId": copyID, "format": "json"})
		if stringValue(t, object(t, object(t, copyExport, "archive"), "book"), "visibility") != "private" {
			t.Fatal("imported archive is not private")
		}
		markdown := callTool(t, ctx, session, "export_book", map[string]any{"bookId": copyID, "format": "markdown"})
		if !strings.Contains(stringValue(t, markdown, "markdown"), title) {
			t.Fatal("Markdown export lost the title")
		}
		// Verify stale delete_book after an append is rejected even when revision stays unchanged.
		copyBeforeAppend := callTool(t, ctx, session, "read_context", map[string]any{
			"bookId": copyID, "branchId": stringValue(t, copyBook, "baselineBranchId"),
		})
		_ = callTool(t, ctx, session, "append_events", map[string]any{
			"bookId":           copyID,
			"branchId":         stringValue(t, copyBook, "baselineBranchId"),
			"operationId":      "op-stale-delete-" + copyID,
			"expectedRevision": copyBeforeAppend["revision"],
			"expectedHeadId":   object(t, copyBeforeAppend, "branch")["headEventId"],
			"events": []map[string]any{{
				"key": "e1", "title": "Concurrent append", "body": "Prevent stale book delete.", "sources": []any{},
			}},
		})
		staleDelete, staleDeleteErr := session.CallTool(ctx, &mcp.CallToolParams{
			Name: "delete_book", Arguments: map[string]any{
				"bookId":                copyID,
				"confirm":               true,
				"expectedRevision":      copyBeforeAppend["revision"],
				"expectedChangeVersion": object(t, copyBeforeAppend, "book")["changeVersion"],
			},
		})
		if staleDeleteErr != nil {
			t.Fatal(staleDeleteErr)
		}
		if !staleDelete.IsError || structured(t, staleDelete)["code"] != "conflict" {
			t.Fatalf("stale delete_book after append = %#v, want conflict", structured(t, staleDelete))
		}
		latestCopyContext := callTool(t, ctx, session, "read_context", map[string]any{
			"bookId": copyID, "branchId": stringValue(t, copyBook, "baselineBranchId"),
		})
		callTool(t, ctx, session, "delete_book", map[string]any{
			"bookId":                copyID,
			"confirm":               true,
			"expectedRevision":      latestCopyContext["revision"],
			"expectedChangeVersion": object(t, latestCopyContext, "book")["changeVersion"],
		})
	}
}

func callTool(
	t *testing.T,
	ctx context.Context,
	session *mcp.ClientSession,
	name string,
	arguments map[string]any,
) map[string]any {
	t.Helper()
	result := callToolResult(t, ctx, session, name, arguments)
	if result.IsError {
		t.Fatalf("%s returned error: %#v", name, structured(t, result))
	}
	return structured(t, result)
}

func callToolResult(
	t *testing.T,
	ctx context.Context,
	session *mcp.ClientSession,
	name string,
	arguments map[string]any,
) *mcp.CallToolResult {
	t.Helper()
	result, err := session.CallTool(ctx, &mcp.CallToolParams{
		Name:      name,
		Arguments: arguments,
	})
	if err != nil {
		t.Fatal(err)
	}
	return result
}

func structured(t *testing.T, result *mcp.CallToolResult) map[string]any {
	t.Helper()
	output, ok := result.StructuredContent.(map[string]any)
	if !ok {
		t.Fatalf("structured content = %T, content = %#v", result.StructuredContent, result.Content)
	}
	return output
}

func object(t *testing.T, value map[string]any, key string) map[string]any {
	t.Helper()
	object, ok := value[key].(map[string]any)
	if !ok {
		t.Fatalf("%s = %#v, want object", key, value[key])
	}
	return object
}

func array(t *testing.T, value map[string]any, key string) []any {
	t.Helper()
	items, ok := value[key].([]any)
	if !ok {
		t.Fatalf("%s = %#v, want array", key, value[key])
	}
	return items
}

func stringValue(t *testing.T, value map[string]any, key string) string {
	t.Helper()
	text, ok := value[key].(string)
	if !ok {
		t.Fatalf("%s = %#v, want string", key, value[key])
	}
	return text
}

func numberValue(t *testing.T, value map[string]any, key string) json.Number {
	t.Helper()
	number, ok := value[key].(json.Number)
	if !ok {
		t.Fatalf("%s = %#v, want json.Number", key, value[key])
	}
	return number
}
