package sqlite

import (
	"context"
	"database/sql"
	"fmt"
	"strings"
	"time"

	"github.com/xswt442-cmd/regyre/internal/app"
	"github.com/xswt442-cmd/regyre/internal/store/storeutil"
)

const sqliteTimeFormat = "2006-01-02T15:04:05.000000Z"

type Store struct {
	db        *sql.DB
	writeLock chan struct{}
}

func NewStore(db *sql.DB) *Store {
	return &Store{
		db:        db,
		writeLock: make(chan struct{}, 1),
	}
}

func (s *Store) Ping(ctx context.Context) error {
	return s.db.PingContext(ctx)
}

func (s *Store) ReadTx(ctx context.Context, fn func(app.ReadRepo) error) error {
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return fmt.Errorf("begin read tx: %w", err)
	}
	defer tx.Rollback()

	if err := fn(&repo{tx: tx}); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit read tx: %w", err)
	}
	return nil
}

func (s *Store) WriteTx(ctx context.Context, fn func(app.WriteRepo) error) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	select {
	case s.writeLock <- struct{}{}:
		defer func() { <-s.writeLock }()
	case <-ctx.Done():
		return ctx.Err()
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin write tx: %w", err)
	}
	defer tx.Rollback()

	if err := fn(&repo{tx: tx}); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit write tx: %w", err)
	}
	return nil
}

type repo struct {
	tx *sql.Tx
}

func formatTime(t time.Time) string {
	return t.UTC().Format(sqliteTimeFormat)
}

func parseTime(raw string) (time.Time, error) {
	parsed, err := time.Parse(sqliteTimeFormat, raw)
	if err != nil {
		return time.Parse(time.RFC3339Nano, raw)
	}
	return parsed, nil
}

const bookSelect = `
	SELECT
		book.id,
		book.title,
		book.description,
		book.visibility,
		book.updated_at,
		book.baseline_branch_id,
		book.revision,
		book.change_version,
		book.latest_append_branch_id,
		book.latest_append_event_id,
		latest_branch.name,
		latest_event.title
	FROM books AS book
	LEFT JOIN branches AS latest_branch
		ON latest_branch.id = book.latest_append_branch_id
	LEFT JOIN events AS latest_event
		ON latest_event.id = book.latest_append_event_id
`

func scanBookRow(scanner interface{ Scan(dest ...any) error }) (app.Book, error) {
	var book app.Book
	var updatedRaw string
	var latestBranchID, latestEventID, latestBranchName, latestEventTitle sql.NullString
	if err := scanner.Scan(
		&book.ID,
		&book.Title,
		&book.Description,
		&book.Visibility,
		&updatedRaw,
		&book.BaselineBranchID,
		&book.Revision,
		&book.ChangeVersion,
		&latestBranchID,
		&latestEventID,
		&latestBranchName,
		&latestEventTitle,
	); err != nil {
		return app.Book{}, err
	}
	updatedAt, err := parseTime(updatedRaw)
	if err != nil {
		return app.Book{}, fmt.Errorf("parse book updated_at %q: %w", updatedRaw, err)
	}
	book.UpdatedAt = updatedAt
	if latestBranchID.Valid {
		book.LatestAppend = &app.LatestAppend{
			BranchID:   latestBranchID.String,
			BranchName: latestBranchName.String,
			EventID:    latestEventID.String,
			EventTitle: latestEventTitle.String,
		}
	}
	return book, nil
}

func (r *repo) forEachIDChunk(
	ids []string,
	fn func(placeholders string, args []any) error,
) (map[string]struct{}, error) {
	idSet := make(map[string]struct{}, len(ids))
	uniqueIDs := make([]string, 0, len(ids))
	for _, id := range ids {
		if _, exists := idSet[id]; exists {
			continue
		}
		idSet[id] = struct{}{}
		uniqueIDs = append(uniqueIDs, id)
	}

	const chunkSize = 400
	for start := 0; start < len(uniqueIDs); start += chunkSize {
		end := start + chunkSize
		if end > len(uniqueIDs) {
			end = len(uniqueIDs)
		}
		chunk := uniqueIDs[start:end]
		args := make([]any, len(chunk))
		placeholders := make([]string, len(chunk))
		for i, id := range chunk {
			placeholders[i] = "?"
			args[i] = id
		}
		if err := fn(strings.Join(placeholders, ","), args); err != nil {
			return nil, err
		}
	}
	return idSet, nil
}

func scanBranchRow(scanner interface{ Scan(dest ...any) error }) (app.Branch, error) {
	var branch app.Branch
	var baselineInt int
	var headEventID, parentBranchID, forkEventID sql.NullString
	if err := scanner.Scan(
		&branch.ID,
		&branch.BookID,
		&branch.Name,
		&headEventID,
		&baselineInt,
		&parentBranchID,
		&forkEventID,
		&branch.Hypothesis,
	); err != nil {
		return app.Branch{}, err
	}
	branch.Baseline = baselineInt != 0
	branch.HeadEventID = storeutil.NullableString(headEventID)
	branch.ParentBranchID = storeutil.NullableString(parentBranchID)
	branch.ForkEventID = storeutil.NullableString(forkEventID)
	return branch, nil
}
