package mcpapi

import "github.com/xswt442-cmd/regyre/internal/app"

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
