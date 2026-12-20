package mcpapi_test

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/xswt442-cmd/regyre/internal/app"
	"github.com/xswt442-cmd/regyre/internal/mcpapi"
	"github.com/xswt442-cmd/regyre/internal/store/sqlite"
)

func TestServerToolsAndInputSchemas(t *testing.T) {
	session := connect(t, mcpapi.NewServer(nil, "http://127.0.0.1:8080"))

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	list, err := session.ListTools(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}

	tools := make(map[string]*mcp.Tool, len(list.Tools))
	for _, tool := range list.Tools {
		tools[tool.Name] = tool
	}
	for _, name := range []string{
		"list_books",
		"create_book",
		"list_branches",
		"fork_branch",
		"read_context",
		"append_events",
		"update_book",
		"update_branch",
		"update_event",
		"delete_branch",
		"delete_book",
		"export_book",
		"import_book",
	} {
		if tools[name] == nil {
			t.Fatalf("missing tool %s", name)
		}
	}

	createSchema := inputSchema(t, tools["create_book"])
	requireRequired(t, createSchema, "title")
	requireOptional(t, createSchema, "description")
	if properties := schemaProperties(t, createSchema); len(properties) != 2 {
		t.Errorf("create_book properties = %v", properties)
	}

	readSchema := inputSchema(t, tools["read_context"])
	requireRequired(t, readSchema, "bookId", "branchId")
	requireOptional(t, readSchema, "expectedRevision", "snapshotHeadId", "afterEventId", "limit", "eventId")

	appendSchema := inputSchema(t, tools["append_events"])
	requireRequired(t, appendSchema, "bookId", "branchId", "operationId", "expectedRevision", "expectedHeadId", "events")
	requireOptional(t, appendSchema, "causality")
	expectedHead := schemaProperties(t, appendSchema)["expectedHeadId"].(map[string]any)
	if !schemaAllowsNull(expectedHead) {
		t.Errorf("expectedHeadId schema = %#v, want nullable", expectedHead)
	}

	updateBookSchema := inputSchema(t, tools["update_book"])
	if _, ok := schemaProperties(t, updateBookSchema)["visibility"]; ok {
		t.Fatal("only the owner UI may publish a book")
	}
	requireRequired(t, updateBookSchema, "bookId", "title", "description", "expectedRevision")

	updateBranchSchema := inputSchema(t, tools["update_branch"])
	requireRequired(t, updateBranchSchema, "bookId", "branchId", "name", "hypothesis", "expectedRevision", "expectedHeadId")
	requireNullableProperty(t, updateBranchSchema, "expectedHeadId")

	updateEventSchema := inputSchema(t, tools["update_event"])
	requireRequired(t, updateEventSchema, "bookId", "branchId", "eventId", "event", "expectedRevision", "expectedHeadId")
	requireOptional(t, updateEventSchema, "confirmedBranchIds")
	requireNullableProperty(t, updateEventSchema, "expectedHeadId")

	deleteBranchSchema := inputSchema(t, tools["delete_branch"])
	requireRequired(t, deleteBranchSchema, "bookId", "branchId", "confirm", "expectedRevision", "expectedHeadId")
	requireNullableProperty(t, deleteBranchSchema, "expectedHeadId")

	deleteBookSchema := inputSchema(t, tools["delete_book"])
	requireRequired(t, deleteBookSchema, "bookId", "confirm", "expectedRevision", "expectedChangeVersion")

	exportBookSchema := inputSchema(t, tools["export_book"])
	requireRequired(t, exportBookSchema, "bookId", "format")

	importBookSchema := inputSchema(t, tools["import_book"])
	requireRequired(t, importBookSchema, "archive")

	for _, fragment := range []string{"expectedRevision", "snapshotHeadId", "afterEventId", "nextAfterEventId", "eventId"} {
		if !strings.Contains(tools["read_context"].Description, fragment) {
			t.Errorf("read_context description lacks %q", fragment)
		}
	}
	for _, fragment := range []string{"operationId", "expectedRevision", "conflict", "key", "causality", "sources"} {
		if !strings.Contains(tools["append_events"].Description, fragment) {
			t.Errorf("append_events description lacks %q", fragment)
		}
	}
	for _, fragment := range []string{"expectedRevision", "confirmationRequired", "affectedBranches", "confirmedBranchIds"} {
		if !strings.Contains(tools["update_event"].Description, fragment) {
			t.Errorf("update_event description lacks %q", fragment)
		}
	}
	for _, fragment := range []string{"formatVersion", "atomic", "private"} {
		if !strings.Contains(tools["import_book"].Description, fragment) {
			t.Errorf("import_book description lacks %q", fragment)
		}
	}

	result, err := session.CallTool(ctx, &mcp.CallToolParams{
		Name:      "create_book",
		Arguments: map[string]any{},
	})
	if err != nil {
		t.Fatal(err)
	}
	if !result.IsError {
		t.Fatal("invalid input result IsError = false")
	}
	structured, ok := result.StructuredContent.(map[string]any)
	if !ok {
		t.Fatalf("invalid input structured content = %T", result.StructuredContent)
	}
	if structured["code"] != "invalid" || structured["error"] == "" {
		t.Fatalf("invalid input structured content = %#v", structured)
	}

	result, err = session.CallTool(ctx, &mcp.CallToolParams{
		Name: "append_events",
		Arguments: map[string]any{
			"bookId":         "00000000-0000-0000-0000-000000000001",
			"branchId":       "00000000-0000-0000-0000-000000000002",
			"operationId":    "missing-revision",
			"expectedHeadId": nil,
			"events":         []any{},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if !result.IsError || structuredContent(t, result)["code"] != "invalid" {
		t.Fatalf("missing append expectedRevision result = %#v", result)
	}

	result, err = session.CallTool(ctx, &mcp.CallToolParams{
		Name: "read_context",
		Arguments: map[string]any{
			"bookId":         "00000000-0000-0000-0000-000000000001",
			"branchId":       "00000000-0000-0000-0000-000000000002",
			"snapshotHeadId": "00000000-0000-0000-0000-000000000003",
			"afterEventId":   "00000000-0000-0000-0000-000000000004",
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if !result.IsError || structuredContent(t, result)["code"] != "invalid" {
		t.Fatalf("missing pagination expectedRevision result = %#v", result)
	}

	result, err = session.CallTool(ctx, &mcp.CallToolParams{
		Name: "export_book",
		Arguments: map[string]any{
			"bookId": "00000000-0000-0000-0000-000000000001",
			"format": "pdf",
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if !result.IsError || structuredContent(t, result)["code"] != "invalid" {
		t.Fatalf("invalid export format result = %#v", result)
	}
}

func connect(t *testing.T, server *mcp.Server) *mcp.ClientSession {
	t.Helper()
	clientTransport, serverTransport := mcp.NewInMemoryTransports()
	serverSession, err := server.Connect(context.Background(), serverTransport, nil)
	if err != nil {
		t.Fatal(err)
	}
	client := mcp.NewClient(&mcp.Implementation{Name: "regyre-test", Version: "1"}, nil)
	clientSession, err := client.Connect(context.Background(), clientTransport, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		clientSession.Close()
		serverSession.Close()
	})
	return clientSession
}

func inputSchema(t *testing.T, tool *mcp.Tool) map[string]any {
	t.Helper()
	data, err := json.Marshal(tool.InputSchema)
	if err != nil {
		t.Fatal(err)
	}
	var schema map[string]any
	if err := json.Unmarshal(data, &schema); err != nil {
		t.Fatal(err)
	}
	return schema
}

func schemaProperties(t *testing.T, schema map[string]any) map[string]any {
	t.Helper()
	properties, ok := schema["properties"].(map[string]any)
	if !ok {
		t.Fatalf("schema properties = %#v", schema["properties"])
	}
	return properties
}

func requireRequired(t *testing.T, schema map[string]any, names ...string) {
	t.Helper()
	required := schemaStrings(schema["required"])
	for _, name := range names {
		if !required[name] {
			t.Errorf("schema required lacks %s: %v", name, schema["required"])
		}
	}
}

func requireOptional(t *testing.T, schema map[string]any, names ...string) {
	t.Helper()
	required := schemaStrings(schema["required"])
	properties := schemaProperties(t, schema)
	for _, name := range names {
		if _, exists := properties[name]; !exists {
			t.Errorf("schema properties lack %s", name)
		}
		if required[name] {
			t.Errorf("schema unexpectedly requires %s", name)
		}
	}
}

func requireNullableProperty(t *testing.T, schema map[string]any, name string) {
	t.Helper()
	property, ok := schemaProperties(t, schema)[name].(map[string]any)
	if !ok {
		t.Fatalf("%s property = %#v", name, schemaProperties(t, schema)[name])
	}
	if !schemaAllowsNull(property) {
		t.Errorf("%s schema = %#v, want nullable", name, property)
	}
}

func structuredContent(t *testing.T, result *mcp.CallToolResult) map[string]any {
	t.Helper()
	output, ok := result.StructuredContent.(map[string]any)
	if !ok {
		t.Fatalf("structured content = %T", result.StructuredContent)
	}
	return output
}

func schemaStrings(value any) map[string]bool {
	result := make(map[string]bool)
	values, _ := value.([]any)
	for _, item := range values {
		if text, ok := item.(string); ok {
			result[text] = true
		}
	}
	return result
}

func schemaAllowsNull(schema map[string]any) bool {
	switch value := schema["type"].(type) {
	case string:
		return value == "null"
	case []any:
		for _, item := range value {
			if item == "null" {
				return true
			}
		}
	}
	return false
}

func TestMCPImportOptionalFieldsAndForkExpectedRevision(t *testing.T) {
	ctx := t.Context()
	db, err := sqlite.Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := sqlite.Migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	svc := app.New(sqlite.NewStore(db))
	session := connect(t, mcpapi.NewServer(svc, "http://127.0.0.1:8080"))

	// Import archive with omitted book.description and baseline branches[].hypothesis.
	archive := map[string]any{
		"formatVersion": app.BookArchiveFormatVersion,
		"book": map[string]any{
			"id":               "11111111-1111-4111-8111-111111111111",
			"title":            "Optional Fields",
			"baselineBranchId": "22222222-2222-4222-8222-222222222222",
		},
		"branches": []map[string]any{{
			"id":             "22222222-2222-4222-8222-222222222222",
			"bookId":         "11111111-1111-4111-8111-111111111111",
			"name":           "Baseline",
			"headEventId":    "33333333-3333-4333-8333-333333333333",
			"baseline":       true,
			"parentBranchId": nil,
			"forkEventId":    nil,
		}},
		"events": []map[string]any{{
			"id":            "33333333-3333-4333-8333-333333333333",
			"branchId":      "22222222-2222-4222-8222-222222222222",
			"predecessorId": nil,
			"title":         "E1",
			"body":          "B1",
			"sources":       []any{},
			"kind":          "baseline",
		}},
		"causalEdges": []any{},
	}
	res, err := session.CallTool(ctx, &mcp.CallToolParams{
		Name:      "import_book",
		Arguments: map[string]any{"archive": archive},
	})
	if err != nil || res.IsError {
		t.Fatalf("import_book with omitted optional fields failed: err=%v res=%+v", err, res)
	}
	imported := structuredContent(t, res)
	importedBook, _ := imported["book"].(map[string]any)
	bookID, _ := importedBook["id"].(string)
	baselineID, _ := importedBook["baselineBranchId"].(string)
	readRes, err := session.CallTool(ctx, &mcp.CallToolParams{
		Name: "read_context",
		Arguments: map[string]any{
			"bookId":   bookID,
			"branchId": baselineID,
		},
	})
	if err != nil || readRes.IsError {
		t.Fatalf("read_context after import failed: err=%v res=%+v", err, readRes)
	}
	readSC := structuredContent(t, readRes)
	eventsSlice, _ := readSC["events"].([]any)
	firstEvent, _ := eventsSlice[0].(map[string]any)
	eventID, _ := firstEvent["id"].(string)

	// Fork with stale expectedRevision must return conflict.
	forkRes, err := session.CallTool(ctx, &mcp.CallToolParams{
		Name: "fork_branch",
		Arguments: map[string]any{
			"bookId":           bookID,
			"parentBranchId":   baselineID,
			"eventId":          eventID,
			"name":             "Alt",
			"hypothesis":       "h",
			"expectedRevision": 99,
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if !forkRes.IsError || structuredContent(t, forkRes)["code"] != "conflict" {
		t.Fatalf("expected conflict for stale fork_branch, got %+v", forkRes)
	}

	// delete_book conflict must expose currentChangeVersion.
	delRes, err := session.CallTool(ctx, &mcp.CallToolParams{
		Name: "delete_book",
		Arguments: map[string]any{
			"bookId":                bookID,
			"confirm":               true,
			"expectedRevision":      99,
			"expectedChangeVersion": 1,
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	sc := structuredContent(t, delRes)
	if !delRes.IsError || sc["code"] != "conflict" || sc["currentChangeVersion"] == nil {
		t.Fatalf("expected conflict with currentChangeVersion, got %+v", sc)
	}
}
