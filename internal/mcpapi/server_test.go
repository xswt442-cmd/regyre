package mcpapi_test

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/xswt442-cmd/regyre/internal/mcpapi"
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
	requireOptional(t, readSchema, "snapshotHeadId", "afterEventId", "limit", "eventId")

	appendSchema := inputSchema(t, tools["append_events"])
	requireRequired(t, appendSchema, "bookId", "branchId", "operationId", "expectedHeadId", "events")
	requireOptional(t, appendSchema, "causality")
	expectedHead := schemaProperties(t, appendSchema)["expectedHeadId"].(map[string]any)
	if !schemaAllowsNull(expectedHead) {
		t.Errorf("expectedHeadId schema = %#v, want nullable", expectedHead)
	}

	for _, fragment := range []string{"snapshotHeadId", "afterEventId", "nextAfterEventId", "eventId"} {
		if !strings.Contains(tools["read_context"].Description, fragment) {
			t.Errorf("read_context description lacks %q", fragment)
		}
	}
	for _, fragment := range []string{"operationId", "conflict", "key", "causality", "sources"} {
		if !strings.Contains(tools["append_events"].Description, fragment) {
			t.Errorf("append_events description lacks %q", fragment)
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
