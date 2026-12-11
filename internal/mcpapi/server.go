package mcpapi

import (
	"context"
	"fmt"
	"net/url"
	"strings"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/xswt442-cmd/regyre/internal/app"
)

const toolTimeout = 5 * time.Second

type serverTools struct {
	service *app.Service
	origin  string
}

type listBooksInput struct{}

type createBookInput struct {
	Title       string `json:"title" jsonschema:"Book title. Required and must not be blank."`
	Description string `json:"description,omitempty" jsonschema:"Optional book description; defaults to empty."`
}

type listBranchesInput struct {
	BookID string `json:"bookId" jsonschema:"Stable book ID returned by list_books or create_book."`
}

type forkBranchInput struct {
	BookID         string `json:"bookId" jsonschema:"Stable book ID."`
	ParentBranchID string `json:"parentBranchId" jsonschema:"Branch whose visible history contains eventId."`
	EventID        string `json:"eventId" jsonschema:"Visible event ID where the new branch forks."`
	Name           string `json:"name" jsonschema:"Name of the new branch. Required."`
	Hypothesis     string `json:"hypothesis" jsonschema:"Changed condition or hypothesis for the new branch. Required."`
}

type readContextInput struct {
	BookID         string  `json:"bookId" jsonschema:"Stable book ID."`
	BranchID       string  `json:"branchId" jsonschema:"Branch to read, including shared ancestor history."`
	SnapshotHeadID *string `json:"snapshotHeadId,omitempty" jsonschema:"Optional visible head that pins this pagination snapshot. Reuse it with afterEventId for later pages."`
	AfterEventID   *string `json:"afterEventId,omitempty" jsonschema:"Optional visible event ID from a previous nextAfterEventId cursor. Requires snapshotHeadId."`
	Limit          *int    `json:"limit,omitempty" jsonschema:"Optional page size from 1 to 200. The app defaults to 50."`
	EventID        *string `json:"eventId,omitempty" jsonschema:"Optional visible event ID to locate and return as selectedEvent."`
}

type appendEventsInput struct {
	BookID         string            `json:"bookId" jsonschema:"Stable book ID."`
	BranchID       string            `json:"branchId" jsonschema:"Branch receiving the events."`
	OperationID    string            `json:"operationId" jsonschema:"Caller-generated idempotency key for this exact append payload."`
	ExpectedHeadID *string           `json:"expectedHeadId" jsonschema:"Required exact current head. Use null only when the branch is empty."`
	Events         []app.BatchEvent  `json:"events" jsonschema:"Ordered new events. Each key must be unique within the batch."`
	Causality      []app.CausalInput `json:"causality,omitempty" jsonschema:"Optional explicit causal edges. A source is either an eventId visible at expectedHeadId or an earlier batch key; targetKey must name a batch event."`
}

type bookWithReaderURL struct {
	app.Book
	ReaderURL string `json:"readerUrl"`
}

type listBooksOutput struct {
	Books []bookWithReaderURL `json:"books"`
}

type createBookOutput struct {
	Book      app.Book `json:"book"`
	ReaderURL string   `json:"readerUrl"`
}

type listBranchesOutput struct {
	Branches []app.Branch `json:"branches"`
}

type forkBranchOutput struct {
	Branch    app.Branch `json:"branch"`
	ReaderURL string     `json:"readerUrl"`
}

type readContextOutput struct {
	app.BranchContext
	ReaderURL string `json:"readerUrl"`
}

type appendEventsOutput struct {
	app.BatchResult
	ReaderURL string            `json:"readerUrl"`
	EventURLs map[string]string `json:"eventUrls"`
}

func NewServer(service *app.Service, origin string) *mcp.Server {
	tools := &serverTools{
		service: service,
		origin:  strings.TrimRight(origin, "/"),
	}
	server := mcp.NewServer(&mcp.Implementation{
		Name:        "regyre",
		Title:       "regyre",
		Description: "Local chronicle tools for reading and extending branch histories.",
		Version:     "0.0.1",
	}, &mcp.ServerOptions{
		Instructions: "Start with list_books or create_book. Read branch context before appending, reuse snapshot cursors for pagination, and retry an append only with the same operationId and exact arguments.",
	})
	server.AddReceivingMiddleware(structureValidationErrors)

	addTool(server, &mcp.Tool{
		Name:        "list_books",
		Description: "List books with stable book and baseline branch IDs plus absolute reader URLs. No arguments.",
	}, tools.listBooks)
	addTool(server, &mcp.Tool{
		Name:        "create_book",
		Description: "Create a book and its empty baseline branch. Returns the persisted book, baseline branch ID, and absolute reader URL.",
	}, tools.createBook)
	addTool(server, &mcp.Tool{
		Name:        "list_branches",
		Description: "List a book's baseline and forked branches, including parent, fork event, hypothesis, and current head.",
	}, tools.listBranches)
	addTool(server, &mcp.Tool{
		Name:        "fork_branch",
		Description: "Create a named branch from an event visible on a parent branch. The new branch inherits history through the fork event and starts with that event as its head. A nonblank hypothesis is required.",
	}, tools.forkBranch)
	addTool(server, &mcp.Tool{
		Name:        "read_context",
		Description: "Read book background, branch provenance, activeHypotheses, fixed snapshot head, visible events, causality, and pagination. Use activeHypotheses for the conditions that apply to the snapshot. For a next page, reuse snapshotHeadId with nextAfterEventId as afterEventId. Use eventId to return one visible event as selectedEvent. limit defaults to 50 and is capped at 200.",
	}, tools.readContext)
	addTool(server, &mcp.Tool{
		Name:        "append_events",
		Description: "Append one or more ordered events to the exact expectedHeadId and optionally add explicit causal edges. operationId is an idempotency key: an identical retry returns the first stored result, while the same operationId with changed arguments returns conflict. Events use unique temporary keys. A causality source is a visible eventId or an earlier batch key; targetKey names a batch event. Do not infer causality from adjacency. Record only user- or agent-supplied sources with a nonblank label and optional http(s) URL; mark unsupported inference in the event body. On conflict, read the latest context before retrying or forking.",
	}, tools.appendEvents)

	return server
}

func addTool[In any](
	server *mcp.Server,
	tool *mcp.Tool,
	handler func(context.Context, In) (any, error),
) {
	mcp.AddTool[In, any](server, tool, func(
		ctx context.Context,
		_ *mcp.CallToolRequest,
		input In,
	) (*mcp.CallToolResult, any, error) {
		callCtx, cancel := context.WithTimeout(ctx, toolTimeout)
		defer cancel()

		output, err := handler(callCtx, input)
		if err != nil {
			return failureResult(err), nil, nil
		}
		result, err := successResult(output)
		if err != nil {
			return failureResult(fmt.Errorf("encode tool result: %w", err)), nil, nil
		}
		return result, nil, nil
	})
}

func (s *serverTools) listBooks(ctx context.Context, _ listBooksInput) (any, error) {
	books, err := s.service.ListBooks(ctx)
	if err != nil {
		return nil, err
	}
	output := listBooksOutput{Books: make([]bookWithReaderURL, len(books))}
	for index, book := range books {
		output.Books[index] = bookWithReaderURL{
			Book:      book,
			ReaderURL: s.readerURL(book.ID, book.BaselineBranchID, ""),
		}
	}
	return output, nil
}

func (s *serverTools) createBook(ctx context.Context, input createBookInput) (any, error) {
	book, err := s.service.CreateBook(ctx, input.Title, input.Description)
	if err != nil {
		return nil, err
	}
	return createBookOutput{
		Book:      book,
		ReaderURL: s.readerURL(book.ID, book.BaselineBranchID, ""),
	}, nil
}

func (s *serverTools) listBranches(ctx context.Context, input listBranchesInput) (any, error) {
	branches, err := s.service.ListBranches(ctx, input.BookID)
	if err != nil {
		return nil, err
	}
	return listBranchesOutput{Branches: branches}, nil
}

func (s *serverTools) forkBranch(ctx context.Context, input forkBranchInput) (any, error) {
	branch, err := s.service.Fork(ctx, input.BookID, input.ParentBranchID, app.ForkInput{
		Name:       input.Name,
		Hypothesis: input.Hypothesis,
		EventID:    input.EventID,
	})
	if err != nil {
		return nil, err
	}
	return forkBranchOutput{
		Branch:    branch,
		ReaderURL: s.readerURL(branch.BookID, branch.ID, optionalString(branch.HeadEventID)),
	}, nil
}

func (s *serverTools) readContext(ctx context.Context, input readContextInput) (any, error) {
	limit := 0
	if input.Limit != nil {
		if *input.Limit < 1 {
			return nil, fmt.Errorf("%w: limit must be a positive integer", app.ErrInvalid)
		}
		limit = *input.Limit
	}
	branchContext, err := s.service.ReadContext(ctx, input.BookID, input.BranchID, app.ContextInput{
		SnapshotHeadID: input.SnapshotHeadID,
		AfterEventID:   optionalString(input.AfterEventID),
		EventID:        optionalString(input.EventID),
		Limit:          limit,
	})
	if err != nil {
		return nil, err
	}

	eventID := optionalString(branchContext.SnapshotHeadID)
	if branchContext.SelectedEvent != nil {
		eventID = branchContext.SelectedEvent.ID
	}
	return readContextOutput{
		BranchContext: branchContext,
		ReaderURL:     s.readerURL(input.BookID, input.BranchID, eventID),
	}, nil
}

func (s *serverTools) appendEvents(ctx context.Context, input appendEventsInput) (any, error) {
	result, err := s.service.AppendBatch(ctx, input.BookID, input.BranchID, app.BatchInput{
		OperationID:    input.OperationID,
		ExpectedHeadID: input.ExpectedHeadID,
		Events:         input.Events,
		Causality:      input.Causality,
	})
	if err != nil {
		return nil, err
	}

	eventURLs := make(map[string]string, len(result.Events))
	for _, event := range result.Events {
		eventURLs[event.ID] = s.readerURL(input.BookID, input.BranchID, event.ID)
	}
	return appendEventsOutput{
		BatchResult: result,
		ReaderURL:   s.readerURL(input.BookID, input.BranchID, result.HeadEventID),
		EventURLs:   eventURLs,
	}, nil
}

func (s *serverTools) readerURL(bookID, branchID, eventID string) string {
	target := s.origin + "/books/" + url.PathEscape(bookID)
	query := url.Values{}
	if branchID != "" {
		query.Set("branch", branchID)
	}
	if eventID != "" {
		query.Set("event", eventID)
	}
	if encoded := query.Encode(); encoded != "" {
		target += "?" + encoded
	}
	return target
}

func optionalString(value *string) string {
	if value == nil {
		return ""
	}
	return *value
}
