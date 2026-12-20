package mcpapi

import (
	"context"
	"fmt"
	"net/url"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/xswt442-cmd/regyre/internal/app"
)

const (
	toolTimeout        = 5 * time.Second
	archiveToolTimeout = 60 * time.Second
)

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
	BookID           string `json:"bookId" jsonschema:"Stable book ID."`
	ParentBranchID   string `json:"parentBranchId" jsonschema:"Branch whose visible history contains eventId."`
	EventID          string `json:"eventId" jsonschema:"Visible event ID where the new branch forks."`
	Name             string `json:"name" jsonschema:"Name of the new branch. Required."`
	Hypothesis       string `json:"hypothesis" jsonschema:"Changed condition or hypothesis for the new branch. Required."`
	ExpectedRevision *int64 `json:"expectedRevision,omitempty" jsonschema:"Optional book revision from read_context or list_books to detect concurrent edits."`
}

type readContextInput struct {
	BookID           string  `json:"bookId" jsonschema:"Stable book ID."`
	BranchID         string  `json:"branchId" jsonschema:"Branch to read, including shared ancestor history."`
	ExpectedRevision *int64  `json:"expectedRevision,omitempty" jsonschema:"Book revision from the first page. Required when afterEventId is supplied."`
	SnapshotHeadID   *string `json:"snapshotHeadId,omitempty" jsonschema:"Optional visible head that pins this pagination snapshot. Reuse it with afterEventId for later pages."`
	AfterEventID     *string `json:"afterEventId,omitempty" jsonschema:"Optional visible event ID from a previous nextAfterEventId cursor. Requires snapshotHeadId."`
	Limit            *int    `json:"limit,omitempty" jsonschema:"Optional page size from 1 to 200. The app defaults to 50."`
	EventID          *string `json:"eventId,omitempty" jsonschema:"Optional visible event ID to locate and return as selectedEvent."`
}

type appendEventsInput struct {
	BookID           string            `json:"bookId" jsonschema:"Stable book ID."`
	BranchID         string            `json:"branchId" jsonschema:"Branch receiving the events."`
	OperationID      string            `json:"operationId" jsonschema:"Caller-generated idempotency key for this exact append payload."`
	ExpectedRevision int64             `json:"expectedRevision" jsonschema:"Required book revision returned by read_context."`
	ExpectedHeadID   *string           `json:"expectedHeadId" jsonschema:"Required exact current head. Use null only when the branch is empty."`
	Events           []app.BatchEvent  `json:"events" jsonschema:"Ordered new events. Each key must be unique within the batch."`
	Causality        []app.CausalInput `json:"causality,omitempty" jsonschema:"Optional explicit causal edges. A source is either an eventId visible at expectedHeadId or an earlier batch key; targetKey must name a batch event."`
}

type updateBookInput struct {
	BookID           string `json:"bookId" jsonschema:"Stable book ID."`
	Title            string `json:"title" jsonschema:"Replacement book title. Required and must not be blank."`
	Description      string `json:"description" jsonschema:"Replacement book description."`
	ExpectedRevision int64  `json:"expectedRevision" jsonschema:"Required book revision returned by list_books or read_context."`
}

type updateBranchInput struct {
	BookID           string  `json:"bookId" jsonschema:"Stable book ID."`
	BranchID         string  `json:"branchId" jsonschema:"Branch to update."`
	Name             string  `json:"name" jsonschema:"Replacement branch name. Required and must not be blank."`
	Hypothesis       string  `json:"hypothesis" jsonschema:"Replacement hypothesis. It must be empty for the baseline branch and nonblank for child branches."`
	ExpectedRevision int64   `json:"expectedRevision" jsonschema:"Required book revision returned by list_books or read_context."`
	ExpectedHeadID   *string `json:"expectedHeadId" jsonschema:"Required exact current branch head. Use null only when the branch is empty."`
}

type updateEventInput struct {
	BookID             string         `json:"bookId" jsonschema:"Stable book ID."`
	BranchID           string         `json:"branchId" jsonschema:"Branch from which eventId is visible."`
	EventID            string         `json:"eventId" jsonschema:"Stable event ID to update."`
	Event              app.EventInput `json:"event" jsonschema:"Replacement title, body, display time, and sources. The event ID, branch, predecessor, and causal topology do not change."`
	ExpectedRevision   int64          `json:"expectedRevision" jsonschema:"Required book revision returned by read_context."`
	ExpectedHeadID     *string        `json:"expectedHeadId" jsonschema:"Required exact current branch head. Use null only when the branch is empty."`
	ConfirmedBranchIDs []string       `json:"confirmedBranchIds,omitempty" jsonschema:"Optional exact affected branch IDs confirmed after a prior preview. The update is rejected if the current affected set differs."`
}

type deleteBranchInput struct {
	BookID           string  `json:"bookId" jsonschema:"Stable book ID."`
	BranchID         string  `json:"branchId" jsonschema:"Non-baseline branch to delete."`
	Confirm          bool    `json:"confirm" jsonschema:"Must be true to delete the branch."`
	ExpectedRevision int64   `json:"expectedRevision" jsonschema:"Required book revision returned by list_books or read_context."`
	ExpectedHeadID   *string `json:"expectedHeadId" jsonschema:"Required exact current branch head. Use null only when the branch is empty."`
}

type deleteBookInput struct {
	BookID                string `json:"bookId" jsonschema:"Stable book ID."`
	Confirm               bool   `json:"confirm" jsonschema:"Must be true to delete the entire book."`
	ExpectedRevision      int64  `json:"expectedRevision" jsonschema:"Required book revision returned by list_books or read_context."`
	ExpectedChangeVersion int64  `json:"expectedChangeVersion" jsonschema:"Required book changeVersion returned by list_books or read_context."`
}

type exportBookInput struct {
	BookID string `json:"bookId" jsonschema:"Stable book ID."`
	Format string `json:"format" jsonschema:"Export format: json for a lossless archive or markdown for readable text."`
}

type importArchiveBookInput struct {
	ID               string `json:"id"`
	Title            string `json:"title"`
	Description      string `json:"description,omitempty"`
	BaselineBranchID string `json:"baselineBranchId"`
	Visibility       string `json:"visibility,omitempty"`
}

type importArchiveBranchInput struct {
	ID             string  `json:"id"`
	BookID         string  `json:"bookId"`
	Name           string  `json:"name"`
	HeadEventID    *string `json:"headEventId"`
	Baseline       bool    `json:"baseline"`
	ParentBranchID *string `json:"parentBranchId"`
	ForkEventID    *string `json:"forkEventId"`
	Hypothesis     string  `json:"hypothesis,omitempty"`
}

type importArchiveInput struct {
	FormatVersion string                     `json:"formatVersion"`
	Book          importArchiveBookInput     `json:"book"`
	Branches      []importArchiveBranchInput `json:"branches"`
	Events        []app.Event                `json:"events"`
	CausalEdges   []app.CausalEdge           `json:"causalEdges"`
}

type importBookInput struct {
	Archive importArchiveInput `json:"archive" jsonschema:"Complete regyre.book.v1 archive to validate and import atomically."`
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

type importBookOutput struct {
	Book      app.Book `json:"book"`
	ReaderURL string   `json:"readerUrl"`
}

type exportBookArchiveOutput struct {
	Archive app.BookArchive `json:"archive"`
}

type exportBookMarkdownOutput struct {
	Markdown string `json:"markdown"`
}

func NewServer(service *app.Service, origin string) *mcp.Server {
	return NewServerWithMode(service, origin, false)
}

func NewServerWithMode(service *app.Service, origin string, hosted bool) *mcp.Server {
	tools := &serverTools{
		service: service,
		origin:  strings.TrimRight(origin, "/"),
	}
	description := "Local chronicle tools for reading and extending branch histories."
	if hosted {
		description = "Hosted chronicle tools for reading and extending branch histories."
	}
	server := mcp.NewServer(&mcp.Implementation{
		Name:        "regyre",
		Title:       "regyre",
		Description: description,
		Version:     "0.0.3",
	}, &mcp.ServerOptions{
		Instructions: "Start with list_books or create_book. Read branch context before appending or changing data. Supply the revision returned by the first read, reuse snapshot cursors for pagination, and retry an append only with the same operationId and exact arguments.",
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
		Description: "Read book background, branch provenance, activeHypotheses, fixed snapshot head, visible events, causality, and pagination. Use activeHypotheses for the conditions that apply to the snapshot. For a next page, reuse snapshotHeadId with nextAfterEventId as afterEventId and supply the expectedRevision returned by the first page. Use eventId to return one visible event as selectedEvent. limit defaults to 50 and is capped at 200.",
	}, tools.readContext)
	addTool(server, &mcp.Tool{
		Name:        "append_events",
		Description: "Append one or more ordered events to the exact expectedRevision and expectedHeadId and optionally add explicit causal edges. operationId is an idempotency key: an identical retry returns the first stored result, while the same operationId with changed arguments returns conflict. Events use unique temporary keys. A causality source is a visible eventId or an earlier batch key; targetKey names a batch event. Do not infer causality from adjacency. Record only user- or agent-supplied sources with a nonblank label and optional http(s) URL; mark unsupported inference in the event body. On conflict, read the latest context before retrying or forking.",
	}, tools.appendEvents)
	addTool(server, &mcp.Tool{
		Name:        "update_book",
		Description: "Replace a book's title and description when expectedRevision is current. Book ID and baselineBranchId remain unchanged. A stale revision returns conflict with currentRevision.",
	}, tools.updateBook)
	addTool(server, &mcp.Tool{
		Name:        "update_branch",
		Description: "Replace a branch's name and hypothesis when expectedRevision and expectedHeadId are current. Baseline hypotheses must remain empty. Parent, fork event, and head are not editable.",
	}, tools.updateBranch)
	addTool(server, &mcp.Tool{
		Name:        "update_event",
		Description: "Replace an event's title, body, display time, and sources when expectedRevision and expectedHeadId are current. Stable IDs, branch, predecessor, and causal edges remain unchanged. If the event is visible on multiple branches, the first call returns confirmationRequired and affectedBranches without writing; call again with the exact confirmedBranchIds after reviewing the affected set.",
	}, tools.updateEvent)
	addTool(server, &mcp.Tool{
		Name:        "delete_branch",
		Description: "Delete a non-baseline branch only when confirm is true, expectedRevision and expectedHeadId are current, and no child branch depends on it. The branch's exclusive events and related causal edges are removed.",
	}, tools.deleteBranch)
	addTool(server, &mcp.Tool{
		Name:        "delete_book",
		Description: "Delete an entire book only when confirm is true and both expectedRevision and expectedChangeVersion are current. Branches, events, sources, causal edges, and operation records are removed with the book.",
	}, tools.deleteBook)
	addToolWithTimeout(server, archiveToolTimeout, &mcp.Tool{
		Name:        "export_book",
		Description: "Export one book as format json for a lossless regyre.book.v1 archive or format markdown for readable text.",
	}, tools.exportBook)
	addToolWithTimeout(server, archiveToolTimeout, &mcp.Tool{
		Name:        "import_book",
		Description: "Run atomic validation and import for one regyre.book.v1 archive. Missing or unsupported formatVersion, broken references, invalid branch heads, or cyclic causality reject the whole archive. Every import creates a new private book with new IDs and returns its reader URL.",
	}, tools.importBook)

	return server
}

func addTool[In any](
	server *mcp.Server,
	tool *mcp.Tool,
	handler func(context.Context, In) (any, error),
) {
	addToolWithTimeout(server, toolTimeout, tool, handler)
}

func addToolWithTimeout[In any](
	server *mcp.Server,
	timeout time.Duration,
	tool *mcp.Tool,
	handler func(context.Context, In) (any, error),
) {
	mcp.AddTool[In, any](server, tool, func(
		ctx context.Context,
		_ *mcp.CallToolRequest,
		input In,
	) (*mcp.CallToolResult, any, error) {
		callCtx, cancel := context.WithTimeout(ctx, timeout)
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
	expectedRevision := int64(0)
	if input.ExpectedRevision != nil {
		if *input.ExpectedRevision < 1 {
			return nil, fmt.Errorf("%w: expectedRevision must be a positive integer", app.ErrInvalid)
		}
		expectedRevision = *input.ExpectedRevision
	}
	branch, err := s.service.Fork(ctx, input.BookID, input.ParentBranchID, app.ForkInput{
		Name:             input.Name,
		Hypothesis:       input.Hypothesis,
		EventID:          input.EventID,
		ExpectedRevision: expectedRevision,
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
	expectedRevision := int64(0)
	if input.ExpectedRevision != nil {
		if *input.ExpectedRevision < 1 {
			return nil, fmt.Errorf("%w: expectedRevision must be a positive integer", app.ErrInvalid)
		}
		expectedRevision = *input.ExpectedRevision
	}
	if input.AfterEventID != nil &&
		strings.TrimSpace(*input.AfterEventID) != "" &&
		expectedRevision == 0 {
		return nil, fmt.Errorf("%w: expectedRevision is required when afterEventId is supplied", app.ErrInvalid)
	}
	limit := 0
	if input.Limit != nil {
		if *input.Limit < 1 {
			return nil, fmt.Errorf("%w: limit must be a positive integer", app.ErrInvalid)
		}
		limit = *input.Limit
	}
	branchContext, err := s.service.ReadContext(ctx, input.BookID, input.BranchID, app.ContextInput{
		ExpectedRevision: expectedRevision,
		SnapshotHeadID:   input.SnapshotHeadID,
		AfterEventID:     optionalString(input.AfterEventID),
		EventID:          optionalString(input.EventID),
		Limit:            limit,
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
		OperationID:      input.OperationID,
		ExpectedRevision: input.ExpectedRevision,
		ExpectedHeadID:   input.ExpectedHeadID,
		Events:           input.Events,
		Causality:        input.Causality,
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

func (s *serverTools) updateBook(ctx context.Context, input updateBookInput) (any, error) {
	return s.service.UpdateBook(ctx, input.BookID, app.BookEdit{
		Title:            input.Title,
		Description:      input.Description,
		ExpectedRevision: input.ExpectedRevision,
	})
}

func (s *serverTools) updateBranch(ctx context.Context, input updateBranchInput) (any, error) {
	return s.service.UpdateBranch(ctx, input.BookID, input.BranchID, app.BranchEdit{
		Name:             input.Name,
		Hypothesis:       input.Hypothesis,
		ExpectedRevision: input.ExpectedRevision,
		ExpectedHeadID:   input.ExpectedHeadID,
	})
}

func (s *serverTools) updateEvent(ctx context.Context, input updateEventInput) (any, error) {
	return s.service.UpdateEvent(ctx, input.BookID, input.BranchID, input.EventID, app.EventEdit{
		Event:              input.Event,
		ExpectedRevision:   input.ExpectedRevision,
		ExpectedHeadID:     input.ExpectedHeadID,
		ConfirmedBranchIDs: input.ConfirmedBranchIDs,
	})
}

func (s *serverTools) deleteBranch(ctx context.Context, input deleteBranchInput) (any, error) {
	return s.service.DeleteBranch(ctx, input.BookID, input.BranchID, app.DeleteInput{
		Confirm:          input.Confirm,
		ExpectedRevision: input.ExpectedRevision,
		ExpectedHeadID:   input.ExpectedHeadID,
	})
}

func (s *serverTools) deleteBook(ctx context.Context, input deleteBookInput) (any, error) {
	return s.service.DeleteBook(ctx, input.BookID, app.DeleteInput{
		Confirm:               input.Confirm,
		ExpectedRevision:      input.ExpectedRevision,
		ExpectedChangeVersion: input.ExpectedChangeVersion,
	})
}

func (s *serverTools) exportBook(ctx context.Context, input exportBookInput) (any, error) {
	if input.Format != "json" && input.Format != "markdown" {
		return nil, fmt.Errorf("%w: format must be json or markdown", app.ErrInvalid)
	}
	archive, err := s.service.ExportBook(ctx, input.BookID)
	if err != nil {
		return nil, err
	}
	if input.Format == "json" {
		return exportBookArchiveOutput{Archive: archive}, nil
	}
	return exportBookMarkdownOutput{Markdown: archive.Markdown()}, nil
}

func (s *serverTools) importBook(ctx context.Context, input importBookInput) (any, error) {
	branches := make([]app.Branch, len(input.Archive.Branches))
	for i, branch := range input.Archive.Branches {
		branches[i] = app.Branch{
			ID:             branch.ID,
			BookID:         branch.BookID,
			Name:           branch.Name,
			HeadEventID:    branch.HeadEventID,
			Baseline:       branch.Baseline,
			ParentBranchID: branch.ParentBranchID,
			ForkEventID:    branch.ForkEventID,
			Hypothesis:     branch.Hypothesis,
		}
	}
	book, err := s.service.ImportBook(ctx, app.BookArchive{
		FormatVersion: input.Archive.FormatVersion,
		Book: app.ArchiveBook{
			ID:               input.Archive.Book.ID,
			Title:            input.Archive.Book.Title,
			Description:      input.Archive.Book.Description,
			BaselineBranchID: input.Archive.Book.BaselineBranchID,
			Visibility:       input.Archive.Book.Visibility,
		},
		Branches:    branches,
		Events:      input.Archive.Events,
		CausalEdges: input.Archive.CausalEdges,
	})
	if err != nil {
		return nil, err
	}
	return importBookOutput{
		Book:      book,
		ReaderURL: s.readerURL(book.ID, book.BaselineBranchID, ""),
	}, nil
}

func (s *serverTools) readerURL(bookID, branchID, eventID string) string {
	bookID = canonicalID(bookID)
	branchID = canonicalID(branchID)
	eventID = canonicalID(eventID)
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

func canonicalID(raw string) string {
	if raw == "" {
		return ""
	}
	if parsed, err := uuid.Parse(strings.TrimSpace(raw)); err == nil {
		return parsed.String()
	}
	return raw
}

func optionalString(value *string) string {
	if value == nil {
		return ""
	}
	return *value
}
