package app

import (
	"context"
	"time"
)

// Store provides transactional read and write access to persistent chronicle state.
type Store interface {
	Ping(ctx context.Context) error
	ReadTx(ctx context.Context, fn func(ReadRepo) error) error
	WriteTx(ctx context.Context, fn func(WriteRepo) error) error
}

// ReadRepo exposes consistent read-only queries inside a snapshot transaction.
type ReadRepo interface {
	BookExists(ctx context.Context, bookID string) (bool, error)
	GetBook(ctx context.Context, bookID string) (Book, error)
	ListBooks(ctx context.Context, publicOnly bool) ([]Book, error)
	GetBranch(ctx context.Context, bookID, branchID string) (Branch, error)
	ListBranches(ctx context.Context, bookID string) ([]Branch, error)
	LoadLineage(ctx context.Context, branchID string) ([]Branch, error)
	LoadVisibleEvents(ctx context.Context, headEventID string) ([]Event, error)
	LoadVisibleEventIDs(ctx context.Context, headEventID string) (map[string]struct{}, error)
	LoadVisibleEventOrder(ctx context.Context, headEventID string) ([]string, error)
	LoadEventsByIDs(ctx context.Context, eventIDs []string) ([]Event, error)
	LoadBookEvents(ctx context.Context, bookID string) ([]Event, error)
	LoadCausalEdgesForEvents(ctx context.Context, eventIDs []string) ([]CausalEdge, error)
	LoadCausalEdgesByTargets(ctx context.Context, targetEventIDs []string) ([]CausalEdge, error)
	LoadBookCausalEdges(ctx context.Context, bookID string) ([]CausalEdge, error)
}

// BookVersions captures the book's optimistic concurrency counters inside LockBook.
type BookVersions struct {
	Revision      int64
	ChangeVersion int64
}

// WriteRepo exposes locked read/write operations inside an atomic write transaction.
type WriteRepo interface {
	ReadRepo
	LockBook(ctx context.Context, bookID string) (BookVersions, error)
	LockBranch(ctx context.Context, bookID, branchID string) (Branch, error)
	CreateBookAndBaseline(ctx context.Context, book Book, baseline Branch, now time.Time) (Book, error)
	InsertFork(ctx context.Context, branch Branch, now time.Time) (Branch, error)
	LookupAppendOperation(ctx context.Context, branchID, operationID string, canonicalPayload []byte) (found bool, payloadMatches bool, storedResult []byte, hasStoredResult bool, err error)
	InsertEvent(ctx context.Context, event Event, createdAt time.Time) error
	InsertCausalEdge(ctx context.Context, edge CausalEdge) error
	UpdateBranchHead(ctx context.Context, bookID, branchID, headEventID string, now time.Time) error
	RecordAppendOperation(ctx context.Context, branchID, operationID string, canonicalPayload []byte, eventID string, resultJSON []byte, createdAt time.Time) error
	UpdateBook(ctx context.Context, bookID, title, description, visibility string, now time.Time) (int64, error)
	UpdateBranch(ctx context.Context, bookID, branchID, name, hypothesis string) (Branch, error)
	BumpBookRevision(ctx context.Context, bookID string, now time.Time) (int64, error)
	UpdateEvent(ctx context.Context, bookID, eventID string, input EventInput) error
	ListImpactedBranches(ctx context.Context, bookID, eventID string) ([]Branch, error)
	HasDependentBranches(ctx context.Context, bookID, branchID string) (bool, error)
	DeleteBranch(ctx context.Context, bookID, branchID string, now time.Time) (int64, error)
	DeleteBook(ctx context.Context, bookID string) error
	ImportBook(ctx context.Context, book Book, branches []Branch, events []Event, edges []CausalEdge) (Book, error)
}
