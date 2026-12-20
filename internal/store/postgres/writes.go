package postgres

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"

	"github.com/xswt442-cmd/regyre/internal/app"
)

func (r *repo) LockBook(ctx context.Context, bookID string) (app.BookVersions, error) {
	var versions app.BookVersions
	err := r.tx.QueryRowContext(ctx, "SELECT revision, change_version FROM books WHERE id = $1 FOR UPDATE", bookID).Scan(&versions.Revision, &versions.ChangeVersion)
	if errors.Is(err, sql.ErrNoRows) {
		return app.BookVersions{}, app.ErrNotFound
	}
	if err != nil {
		return app.BookVersions{}, fmt.Errorf("lock book: %w", err)
	}
	return versions, nil
}

func (r *repo) LockBranch(ctx context.Context, bookID, branchID string) (app.Branch, error) {
	branch, err := scanBranchRow(r.tx.QueryRowContext(ctx, `
		SELECT id, book_id, name, head_event_id, baseline, parent_branch_id, fork_event_id, hypothesis
		FROM branches
		WHERE id = $1 AND book_id = $2
		FOR UPDATE
	`, branchID, bookID))
	if errors.Is(err, sql.ErrNoRows) {
		return app.Branch{}, app.ErrNotFound
	}
	if err != nil {
		return app.Branch{}, fmt.Errorf("lock branch: %w", err)
	}
	return branch, nil
}

func (r *repo) CreateBookAndBaseline(
	ctx context.Context,
	book app.Book,
	baseline app.Branch,
	now time.Time,
) (app.Book, error) {
	changeVersion := book.ChangeVersion
	if changeVersion < 1 {
		changeVersion = 1
	}
	var created app.Book
	err := r.tx.QueryRowContext(ctx, `
		INSERT INTO books (id, title, description, visibility, baseline_branch_id, updated_at, revision, change_version)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
		RETURNING id, title, description, visibility, updated_at, baseline_branch_id, revision, change_version
	`, book.ID, book.Title, book.Description, book.Visibility, book.BaselineBranchID, now, book.Revision, changeVersion).Scan(
		&created.ID,
		&created.Title,
		&created.Description,
		&created.Visibility,
		&created.UpdatedAt,
		&created.BaselineBranchID,
		&created.Revision,
		&created.ChangeVersion,
	)
	if err != nil {
		return app.Book{}, fmt.Errorf("insert book: %w", err)
	}

	if _, err := r.tx.ExecContext(ctx, `
		INSERT INTO branches (id, book_id, name, baseline)
		VALUES ($1, $2, $3, true)
	`, baseline.ID, baseline.BookID, baseline.Name); err != nil {
		return app.Book{}, fmt.Errorf("insert baseline branch: %w", err)
	}
	return created, nil
}

func (r *repo) InsertFork(ctx context.Context, branch app.Branch, now time.Time) (app.Branch, error) {
	created, err := scanBranchRow(r.tx.QueryRowContext(ctx, `
		INSERT INTO branches (
			id, book_id, name, head_event_id, baseline, parent_branch_id, fork_event_id, hypothesis
		)
		VALUES ($1, $2, $3, $4, false, $5, $6, $7)
		RETURNING id, book_id, name, head_event_id, baseline, parent_branch_id, fork_event_id, hypothesis
	`, branch.ID, branch.BookID, branch.Name, branch.HeadEventID, branch.ParentBranchID, branch.ForkEventID, branch.Hypothesis))
	if err != nil {
		return app.Branch{}, fmt.Errorf("insert fork branch: %w", err)
	}
	if _, err := r.tx.ExecContext(ctx, `
		UPDATE books
		SET updated_at = GREATEST(updated_at, $2), change_version = change_version + 1
		WHERE id = $1
	`, branch.BookID, now); err != nil {
		return app.Branch{}, fmt.Errorf("touch book: %w", err)
	}
	return created, nil
}

func (r *repo) LookupAppendOperation(
	ctx context.Context,
	branchID, operationID string,
	canonicalPayload []byte,
) (bool, bool, []byte, bool, error) {
	var payloadMatches bool
	var storedResult sql.NullString
	err := r.tx.QueryRowContext(ctx, `
		SELECT request_payload = $3::jsonb, result::text
		FROM append_operations
		WHERE branch_id = $1 AND operation_id = $2
	`, branchID, operationID, string(canonicalPayload)).Scan(&payloadMatches, &storedResult)
	if errors.Is(err, sql.ErrNoRows) {
		return false, false, nil, false, nil
	}
	if err != nil {
		return false, false, nil, false, fmt.Errorf("read append operation: %w", err)
	}
	if storedResult.Valid {
		return true, payloadMatches, []byte(storedResult.String), true, nil
	}
	return true, payloadMatches, nil, false, nil
}

func (r *repo) InsertEvent(ctx context.Context, event app.Event, createdAt time.Time) error {
	var predecessorID any
	if event.PredecessorID != nil {
		predecessorID = *event.PredecessorID
	}
	if _, err := r.tx.ExecContext(ctx, `
		INSERT INTO events (id, branch_id, predecessor_id, title, body, display_time, event_kind, created_at)
		VALUES ($1, $2, $3, $4, $5, NULLIF($6, ''), $7, $8)
	`, event.ID, event.BranchID, predecessorID, event.Title, event.Body, event.DisplayTime, event.Kind, createdAt); err != nil {
		return fmt.Errorf("insert event: %w", err)
	}
	for position, source := range event.Sources {
		if _, err := r.tx.ExecContext(ctx, `
			INSERT INTO event_sources (event_id, position, label, url)
			VALUES ($1, $2, $3, NULLIF($4, ''))
		`, event.ID, position, source.Label, source.URL); err != nil {
			return fmt.Errorf("insert event source: %w", err)
		}
	}
	return nil
}

func (r *repo) InsertCausalEdge(ctx context.Context, edge app.CausalEdge) error {
	if _, err := r.tx.ExecContext(ctx, `
		INSERT INTO causal_edges (source_event_id, target_event_id, explanation)
		VALUES ($1, $2, $3)
	`, edge.SourceEventID, edge.TargetEventID, edge.Explanation); err != nil {
		return fmt.Errorf("insert causal edge: %w", err)
	}
	return nil
}

func (r *repo) UpdateBranchHead(ctx context.Context, bookID, branchID, headEventID string, now time.Time) error {
	if _, err := r.tx.ExecContext(ctx, `
		UPDATE branches SET head_event_id = $1 WHERE id = $2
	`, headEventID, branchID); err != nil {
		return fmt.Errorf("advance branch: %w", err)
	}
	if _, err := r.tx.ExecContext(ctx, `
		UPDATE books
		SET
			updated_at = GREATEST(updated_at, $4),
			latest_append_branch_id = $2,
			latest_append_event_id = $3,
			change_version = change_version + 1
		WHERE id = $1
	`, bookID, branchID, headEventID, now); err != nil {
		return fmt.Errorf("touch book: %w", err)
	}
	return nil
}

func (r *repo) RecordAppendOperation(
	ctx context.Context,
	branchID, operationID string,
	canonicalPayload []byte,
	eventID string,
	resultJSON []byte,
	createdAt time.Time,
) error {
	if _, err := r.tx.ExecContext(ctx, `
		INSERT INTO append_operations (branch_id, operation_id, request_payload, event_id, result, created_at)
		VALUES ($1, $2, $3::jsonb, $4, $5::jsonb, $6)
	`, branchID, operationID, string(canonicalPayload), eventID, string(resultJSON), createdAt); err != nil {
		return fmt.Errorf("record append operation: %w", err)
	}
	return nil
}
func (r *repo) ImportBook(
	ctx context.Context,
	book app.Book,
	branches []app.Branch,
	events []app.Event,
	edges []app.CausalEdge,
) (app.Book, error) {
	changeVersion := book.ChangeVersion
	if changeVersion < 1 {
		changeVersion = 1
	}
	if _, err := r.tx.ExecContext(ctx, `
		INSERT INTO books (id, title, description, visibility, baseline_branch_id, updated_at, revision, change_version)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
	`, book.ID, book.Title, book.Description, book.Visibility, book.BaselineBranchID, book.UpdatedAt, book.Revision, changeVersion); err != nil {
		return app.Book{}, fmt.Errorf("insert imported book: %w", err)
	}
	branchStmt, err := r.tx.PrepareContext(ctx, `
		INSERT INTO branches (id, book_id, name, head_event_id, baseline, parent_branch_id, fork_event_id, hypothesis)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
	`)
	if err != nil {
		return app.Book{}, fmt.Errorf("prepare imported branch insert: %w", err)
	}
	defer branchStmt.Close()
	for _, branch := range branches {
		if _, err := branchStmt.ExecContext(ctx,
			branch.ID, branch.BookID, branch.Name, branch.HeadEventID, branch.Baseline, branch.ParentBranchID, branch.ForkEventID, branch.Hypothesis,
		); err != nil {
			return app.Book{}, fmt.Errorf("insert imported branch %q: %w", branch.Name, err)
		}
	}
	eventStmt, err := r.tx.PrepareContext(ctx, `
		INSERT INTO events (id, branch_id, predecessor_id, title, body, display_time, event_kind, created_at)
		VALUES ($1, $2, $3, $4, $5, NULLIF($6, ''), $7, $8)
	`)
	if err != nil {
		return app.Book{}, fmt.Errorf("prepare imported event insert: %w", err)
	}
	defer eventStmt.Close()
	sourceStmt, err := r.tx.PrepareContext(ctx, `
		INSERT INTO event_sources (event_id, position, label, url)
		VALUES ($1, $2, $3, NULLIF($4, ''))
	`)
	if err != nil {
		return app.Book{}, fmt.Errorf("prepare imported source insert: %w", err)
	}
	defer sourceStmt.Close()
	for _, event := range events {
		if _, err := eventStmt.ExecContext(ctx,
			event.ID, event.BranchID, event.PredecessorID, event.Title, event.Body, event.DisplayTime, event.Kind, book.UpdatedAt,
		); err != nil {
			return app.Book{}, fmt.Errorf("insert event: %w", err)
		}
		for position, source := range event.Sources {
			if _, err := sourceStmt.ExecContext(ctx, event.ID, position, source.Label, source.URL); err != nil {
				return app.Book{}, fmt.Errorf("insert event source: %w", err)
			}
		}
	}
	edgeStmt, err := r.tx.PrepareContext(ctx, `
		INSERT INTO causal_edges (source_event_id, target_event_id, explanation)
		VALUES ($1, $2, $3)
	`)
	if err != nil {
		return app.Book{}, fmt.Errorf("prepare imported causal edge insert: %w", err)
	}
	defer edgeStmt.Close()
	for _, edge := range edges {
		if _, err := edgeStmt.ExecContext(ctx, edge.SourceEventID, edge.TargetEventID, edge.Explanation); err != nil {
			return app.Book{}, fmt.Errorf("insert causal edge: %w", err)
		}
	}
	return r.GetBook(ctx, book.ID)
}
