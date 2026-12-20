package sqlite

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"time"

	"github.com/xswt442-cmd/regyre/internal/app"
)

func (r *repo) LockBook(ctx context.Context, bookID string) (app.BookVersions, error) {
	var versions app.BookVersions
	err := r.tx.QueryRowContext(ctx, "SELECT revision, change_version FROM books WHERE id = ?", bookID).Scan(&versions.Revision, &versions.ChangeVersion)
	if errors.Is(err, sql.ErrNoRows) {
		return app.BookVersions{}, app.ErrNotFound
	}
	if err != nil {
		return app.BookVersions{}, fmt.Errorf("lock book: %w", err)
	}
	return versions, nil
}

func (r *repo) LockBranch(ctx context.Context, bookID, branchID string) (app.Branch, error) {
	return r.GetBranch(ctx, bookID, branchID)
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
	ts := formatTime(now)
	if _, err := r.tx.ExecContext(ctx, `
		INSERT INTO books (id, title, description, visibility, created_at, updated_at, baseline_branch_id, revision, change_version)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
	`, book.ID, book.Title, book.Description, book.Visibility, ts, ts, book.BaselineBranchID, book.Revision, changeVersion); err != nil {
		return app.Book{}, fmt.Errorf("insert book: %w", err)
	}
	if _, err := r.tx.ExecContext(ctx, `
		INSERT INTO branches (id, book_id, name, baseline)
		VALUES (?, ?, ?, 1)
	`, baseline.ID, baseline.BookID, baseline.Name); err != nil {
		return app.Book{}, fmt.Errorf("insert baseline branch: %w", err)
	}
	return r.GetBook(ctx, book.ID)
}

func (r *repo) InsertFork(ctx context.Context, branch app.Branch, now time.Time) (app.Branch, error) {
	if _, err := r.tx.ExecContext(ctx, `
		INSERT INTO branches (
			id, book_id, name, head_event_id, baseline, parent_branch_id, fork_event_id, hypothesis
		)
		VALUES (?, ?, ?, ?, 0, ?, ?, ?)
	`, branch.ID, branch.BookID, branch.Name, branch.HeadEventID, branch.ParentBranchID, branch.ForkEventID, branch.Hypothesis); err != nil {
		return app.Branch{}, fmt.Errorf("insert fork branch: %w", err)
	}
	if _, err := r.tx.ExecContext(ctx, `
		UPDATE books
		SET updated_at = MAX(updated_at, ?), change_version = change_version + 1
		WHERE id = ?
	`, formatTime(now), branch.BookID); err != nil {
		return app.Branch{}, fmt.Errorf("touch book: %w", err)
	}
	return r.GetBranch(ctx, branch.BookID, branch.ID)
}

func jsonEqual(a, b []byte) bool {
	var left, right any
	leftDec := json.NewDecoder(bytes.NewReader(a))
	leftDec.UseNumber()
	if err := leftDec.Decode(&left); err != nil {
		return false
	}
	rightDec := json.NewDecoder(bytes.NewReader(b))
	rightDec.UseNumber()
	if err := rightDec.Decode(&right); err != nil {
		return false
	}
	return reflect.DeepEqual(left, right)
}

func (r *repo) LookupAppendOperation(
	ctx context.Context,
	branchID, operationID string,
	canonicalPayload []byte,
) (bool, bool, []byte, bool, error) {
	var storedPayload string
	var storedResult sql.NullString
	err := r.tx.QueryRowContext(ctx, `
		SELECT request_payload, result
		FROM append_operations
		WHERE branch_id = ? AND operation_id = ?
	`, branchID, operationID).Scan(&storedPayload, &storedResult)
	if errors.Is(err, sql.ErrNoRows) {
		return false, false, nil, false, nil
	}
	if err != nil {
		return false, false, nil, false, fmt.Errorf("read append operation: %w", err)
	}
	matches := jsonEqual([]byte(storedPayload), canonicalPayload)
	if storedResult.Valid {
		return true, matches, []byte(storedResult.String), true, nil
	}
	return true, matches, nil, false, nil
}

func (r *repo) InsertEvent(ctx context.Context, event app.Event, createdAt time.Time) error {
	var predecessorID any
	if event.PredecessorID != nil {
		predecessorID = *event.PredecessorID
	}
	if _, err := r.tx.ExecContext(ctx, `
		INSERT INTO events (id, branch_id, predecessor_id, title, body, display_time, event_kind, created_at)
		VALUES (?, ?, ?, ?, ?, NULLIF(?, ''), ?, ?)
	`, event.ID, event.BranchID, predecessorID, event.Title, event.Body, event.DisplayTime, event.Kind, formatTime(createdAt)); err != nil {
		return fmt.Errorf("insert event: %w", err)
	}
	for position, source := range event.Sources {
		if _, err := r.tx.ExecContext(ctx, `
			INSERT INTO event_sources (event_id, position, label, url)
			VALUES (?, ?, ?, NULLIF(?, ''))
		`, event.ID, position, source.Label, source.URL); err != nil {
			return fmt.Errorf("insert event source: %w", err)
		}
	}
	return nil
}

func (r *repo) InsertCausalEdge(ctx context.Context, edge app.CausalEdge) error {
	if _, err := r.tx.ExecContext(ctx, `
		INSERT INTO causal_edges (source_event_id, target_event_id, explanation)
		VALUES (?, ?, ?)
	`, edge.SourceEventID, edge.TargetEventID, edge.Explanation); err != nil {
		return fmt.Errorf("insert causal edge: %w", err)
	}
	return nil
}

func (r *repo) UpdateBranchHead(ctx context.Context, bookID, branchID, headEventID string, now time.Time) error {
	if _, err := r.tx.ExecContext(ctx, `
		UPDATE branches SET head_event_id = ? WHERE id = ?
	`, headEventID, branchID); err != nil {
		return fmt.Errorf("advance branch: %w", err)
	}
	if _, err := r.tx.ExecContext(ctx, `
		UPDATE books
		SET
			updated_at = MAX(updated_at, ?),
			latest_append_branch_id = ?,
			latest_append_event_id = ?,
			change_version = change_version + 1
		WHERE id = ?
	`, formatTime(now), branchID, headEventID, bookID); err != nil {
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
		VALUES (?, ?, ?, ?, ?, ?)
	`, branchID, operationID, string(canonicalPayload), eventID, string(resultJSON), formatTime(createdAt)); err != nil {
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
	ts := formatTime(book.UpdatedAt)
	if _, err := r.tx.ExecContext(ctx, `
		INSERT INTO books (id, title, description, visibility, created_at, updated_at, baseline_branch_id, revision, change_version)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
	`, book.ID, book.Title, book.Description, book.Visibility, ts, ts, book.BaselineBranchID, book.Revision, changeVersion); err != nil {
		return app.Book{}, fmt.Errorf("insert imported book: %w", err)
	}
	branchStmt, err := r.tx.PrepareContext(ctx, `
		INSERT INTO branches (id, book_id, name, head_event_id, baseline, parent_branch_id, fork_event_id, hypothesis)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)
	`)
	if err != nil {
		return app.Book{}, fmt.Errorf("prepare imported branch insert: %w", err)
	}
	defer branchStmt.Close()
	for _, branch := range branches {
		baselineInt := 0
		if branch.Baseline {
			baselineInt = 1
		}
		if _, err := branchStmt.ExecContext(ctx,
			branch.ID, branch.BookID, branch.Name, branch.HeadEventID, baselineInt, branch.ParentBranchID, branch.ForkEventID, branch.Hypothesis,
		); err != nil {
			return app.Book{}, fmt.Errorf("insert imported branch %q: %w", branch.Name, err)
		}
	}
	eventStmt, err := r.tx.PrepareContext(ctx, `
		INSERT INTO events (id, branch_id, predecessor_id, title, body, display_time, event_kind, created_at)
		VALUES (?, ?, ?, ?, ?, NULLIF(?, ''), ?, ?)
	`)
	if err != nil {
		return app.Book{}, fmt.Errorf("prepare imported event insert: %w", err)
	}
	defer eventStmt.Close()
	sourceStmt, err := r.tx.PrepareContext(ctx, `
		INSERT INTO event_sources (event_id, position, label, url)
		VALUES (?, ?, ?, NULLIF(?, ''))
	`)
	if err != nil {
		return app.Book{}, fmt.Errorf("prepare imported source insert: %w", err)
	}
	defer sourceStmt.Close()
	for _, event := range events {
		var predecessorID any
		if event.PredecessorID != nil {
			predecessorID = *event.PredecessorID
		}
		if _, err := eventStmt.ExecContext(ctx,
			event.ID, event.BranchID, predecessorID, event.Title, event.Body, event.DisplayTime, event.Kind, ts,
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
		VALUES (?, ?, ?)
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
