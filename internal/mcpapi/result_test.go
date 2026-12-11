package mcpapi

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/xswt442-cmd/regyre/internal/app"
)

func TestUnavailableErrorHidesInternalDetails(t *testing.T) {
	result := failureResult(errors.New("database password leaked"))
	output := result.StructuredContent.(errorOutput)
	if output.Code != "unavailable" || output.Error != "service unavailable" {
		t.Fatalf("unavailable output = %#v", output)
	}
	content := result.Content[0].(*mcp.TextContent).Text
	if strings.Contains(content, "password") {
		t.Fatalf("unavailable content leaks internal error: %s", content)
	}
}

func TestConflictErrorIncludesExplicitNullHead(t *testing.T) {
	result := failureResult(&app.ConflictError{})
	data, err := json.Marshal(result.StructuredContent)
	if err != nil {
		t.Fatal(err)
	}
	var output map[string]any
	if err := json.Unmarshal(data, &output); err != nil {
		t.Fatal(err)
	}
	if value, exists := output["currentHeadId"]; !exists || value != nil {
		t.Fatalf("currentHeadId = %#v, present=%v", value, exists)
	}

	invalid := failureResult(app.ErrInvalid)
	data, err = json.Marshal(invalid.StructuredContent)
	if err != nil {
		t.Fatal(err)
	}
	output = make(map[string]any)
	if err := json.Unmarshal(data, &output); err != nil {
		t.Fatal(err)
	}
	if _, exists := output["currentHeadId"]; exists {
		t.Fatalf("invalid output unexpectedly has currentHeadId: %s", data)
	}
}
