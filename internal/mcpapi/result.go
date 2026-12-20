package mcpapi

import (
	"context"
	"encoding/json"
	"errors"
	"log"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/xswt442-cmd/regyre/internal/app"
)

type errorOutput struct {
	Code                 string   `json:"code"`
	Error                string   `json:"error"`
	CurrentHeadID        **string `json:"currentHeadId,omitempty"`
	CurrentRevision      *int64   `json:"currentRevision,omitempty"`
	CurrentChangeVersion *int64   `json:"currentChangeVersion,omitempty"`
}

func successResult(output any) (*mcp.CallToolResult, error) {
	data, err := json.Marshal(output)
	if err != nil {
		return nil, err
	}
	return &mcp.CallToolResult{
		Content: []mcp.Content{
			&mcp.TextContent{Text: string(data)},
		},
		StructuredContent: output,
	}, nil
}

func failureResult(err error) *mcp.CallToolResult {
	output := errorOutputFor(err)
	if output.Code == "unavailable" {
		log.Print(err)
	}
	return errorResult(output)
}

func errorOutputFor(err error) errorOutput {
	var conflict *app.ConflictError
	switch {
	case errors.As(err, &conflict):
		revision := conflict.CurrentRevision
		output := errorOutput{
			Code:            "conflict",
			Error:           err.Error(),
			CurrentHeadID:   &conflict.CurrentHeadID,
			CurrentRevision: &revision,
		}
		if conflict.CurrentChangeVersion > 0 {
			changeVersion := conflict.CurrentChangeVersion
			output.CurrentChangeVersion = &changeVersion
		}
		return output
	case errors.Is(err, app.ErrOutsideHistory):
		return errorOutput{Code: "outside_history", Error: err.Error()}
	case errors.Is(err, app.ErrInvalid):
		return errorOutput{Code: "invalid", Error: err.Error()}
	case errors.Is(err, app.ErrNotFound):
		return errorOutput{Code: "not_found", Error: err.Error()}
	default:
		return errorOutput{Code: "unavailable", Error: "service unavailable"}
	}
}

func errorResult(output errorOutput) *mcp.CallToolResult {
	data, err := json.Marshal(output)
	if err != nil {
		panic("marshal MCP error result: " + err.Error())
	}
	return &mcp.CallToolResult{
		Content: []mcp.Content{
			&mcp.TextContent{Text: string(data)},
		},
		StructuredContent: output,
		IsError:           true,
	}
}

func structureValidationErrors(next mcp.MethodHandler) mcp.MethodHandler {
	return func(ctx context.Context, method string, request mcp.Request) (mcp.Result, error) {
		result, err := next(ctx, method, request)
		if err != nil || method != "tools/call" {
			return result, err
		}
		callResult, ok := result.(*mcp.CallToolResult)
		if !ok || !callResult.IsError || callResult.StructuredContent != nil {
			return result, err
		}

		message := "invalid tool arguments"
		if toolErr := callResult.GetError(); toolErr != nil {
			message = toolErr.Error()
		}
		return errorResult(errorOutput{Code: "invalid", Error: message}), nil
	}
}
