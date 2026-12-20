package sqlite

import (
	"context"
	"fmt"
	"time"

	"github.com/xswt442-cmd/regyre/internal/app"
	"github.com/xswt442-cmd/regyre/internal/store/storeutil"
)

func (r *repo) UpdateBook(ctx context.Context, bookID, title, description, visibility string, now time.Time) (int64, error) {
	var revision int64
	err := r.tx.QueryRowContext(ctx, `
		UPDATE books
		SET
			title = ?,
			description = ?,
			visibility = COALESCE(NULLIF(?, ''), visibility),
			revision = revision + 1,
			change_version = change_version + 1,
			updated_at = MAX(updated_at, ?)
		WHERE id = ?
		RETURNING revision
	`, title, description, visibility, formatTime(now), bookID).Scan(&revision)
	if err != nil {
		return 0, fmt.Errorf("update book: %w", err)
	}
	return revision, nil
}

func (r *repo) UpdateBranch(ctx context.Context, bookID, branchID, name, hypothesis string) (app.Branch, error) {
	if _, err := r.tx.ExecContext(ctx, `
		UPDATE branches SET name = ?, hypothesis = ? WHERE book_id = ? AND id = ?
	`, name, hypothesis, bookID, branchID); err != nil {
		return app.Branch{}, fmt.Errorf("update branch: %w", err)
	}
	return r.GetBranch(ctx, bookID, branchID)
}

func (r *repo) BumpBookRevision(ctx context.Context, bookID string, now time.Time) (int64, error) {
	var revision int64
	err := r.tx.QueryRowContext(ctx, `
		UPDATE books
		SET revision = revision + 1, change_version = change_version + 1, updated_at = MAX(updated_at, ?)
		WHERE id = ?
		RETURNING revision
	`, formatTime(now), bookID).Scan(&revision)
	if err != nil {
		return 0, fmt.Errorf("bump book revision: %w", err)
	}
	return revision, nil
}

func (r *repo) UpdateEvent(ctx context.Context, bookID, eventID string, input app.EventInput) error {
	res, err := r.tx.ExecContext(ctx, `
		UPDATE events
		SET title = ?, body = ?, display_time = NULLIF(?, '')
		WHERE id = ? AND branch_id IN (SELECT id FROM branches WHERE book_id = ?)
	`, input.Title, input.Body, input.DisplayTime, eventID, bookID)
	if err != nil {
		return fmt.Errorf("update event: %w", err)
	}
	affected, err := res.RowsAffected()
	if err != nil {
		return fmt.Errorf("update event rows affected: %w", err)
	}
	if affected == 0 {
		return app.ErrNotFound
	}
	if _, err := r.tx.ExecContext(ctx, `
		DELETE FROM event_sources WHERE event_id = ?
	`, eventID); err != nil {
		return fmt.Errorf("replace event sources: %w", err)
	}
	for position, source := range input.Sources {
		if _, err := r.tx.ExecContext(ctx, `
			INSERT INTO event_sources (event_id, position, label, url)
			VALUES (?, ?, ?, NULLIF(?, ''))
		`, eventID, position, source.Label, source.URL); err != nil {
			return fmt.Errorf("insert event source: %w", err)
		}
	}
	return nil
}

func (r *repo) ListImpactedBranches(ctx context.Context, bookID, eventID string) ([]app.Branch, error) {
	rows, err := r.tx.QueryContext(ctx, `
		WITH RECURSIVE descendants AS (
			SELECT id
			FROM events
			WHERE id = ?

			UNION ALL

			SELECT event.id
			FROM events AS event
			JOIN descendants ON event.predecessor_id = descendants.id
		)
		SELECT
			branch.id, branch.book_id, branch.name, branch.head_event_id,
			branch.baseline, branch.parent_branch_id, branch.fork_event_id, branch.hypothesis
		FROM branches AS branch
		WHERE branch.book_id = ?
		  AND branch.head_event_id IN (SELECT id FROM descendants)
	`, eventID, bookID)
	if err != nil {
		return nil, fmt.Errorf("read affected branches: %w", err)
	}
	defer rows.Close()

	branches := make([]app.Branch, 0)
	for rows.Next() {
		branch, err := scanBranchRow(rows)
		if err != nil {
			return nil, fmt.Errorf("read affected branch: %w", err)
		}
		branches = append(branches, branch)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("read affected branches: %w", err)
	}
	storeutil.SortBranches(branches)
	return branches, nil
}

func (r *repo) HasDependentBranches(ctx context.Context, bookID, branchID string) (bool, error) {
	var hasDependents bool
	if err := r.tx.QueryRowContext(ctx, `
		SELECT EXISTS (
			SELECT 1
			FROM branches AS dependent
			WHERE dependent.book_id = ?
			  AND dependent.id <> ?
			  AND (
				dependent.parent_branch_id = ?
				OR dependent.head_event_id IN (SELECT id FROM events WHERE branch_id = ?)
				OR dependent.fork_event_id IN (SELECT id FROM events WHERE branch_id = ?)
			  )
		)
	`, bookID, branchID, branchID, branchID, branchID).Scan(&hasDependents); err != nil {
		return false, fmt.Errorf("check branch dependents: %w", err)
	}
	return hasDependents, nil
}

func (r *repo) DeleteBranch(ctx context.Context, bookID, branchID string, now time.Time) (int64, error) {
	var revision int64
	err := r.tx.QueryRowContext(ctx, `
		UPDATE books
		SET
			revision = revision + 1,
			change_version = change_version + 1,
			updated_at = MAX(updated_at, ?),
			latest_append_branch_id = CASE WHEN latest_append_branch_id = ? THEN NULL ELSE latest_append_branch_id END,
			latest_append_event_id = CASE WHEN latest_append_branch_id = ? THEN NULL ELSE latest_append_event_id END
		WHERE id = ?
		RETURNING revision
	`, formatTime(now), branchID, branchID, bookID).Scan(&revision)
	if err != nil {
		return 0, fmt.Errorf("prepare branch deletion: %w", err)
	}
	if _, err := r.tx.ExecContext(ctx, `
		DELETE FROM causal_edges
		WHERE source_event_id IN (SELECT id FROM events WHERE branch_id = ?)
		   OR target_event_id IN (SELECT id FROM events WHERE branch_id = ?)
	`, branchID, branchID); err != nil {
		return 0, fmt.Errorf("delete branch causal edges: %w", err)
	}
	if _, err := r.tx.ExecContext(ctx, `DELETE FROM append_operations WHERE branch_id = ?`, branchID); err != nil {
		return 0, fmt.Errorf("delete branch append operations: %w", err)
	}
	if _, err := r.tx.ExecContext(ctx, `UPDATE branches SET head_event_id = NULL WHERE id = ?`, branchID); err != nil {
		return 0, fmt.Errorf("detach branch head: %w", err)
	}
	if _, err := r.tx.ExecContext(ctx, `DELETE FROM events WHERE branch_id = ?`, branchID); err != nil {
		return 0, fmt.Errorf("delete branch events: %w", err)
	}
	if _, err := r.tx.ExecContext(ctx, `DELETE FROM branches WHERE book_id = ? AND id = ?`, bookID, branchID); err != nil {
		return 0, fmt.Errorf("delete branch: %w", err)
	}
	return revision, nil
}

func (r *repo) DeleteBook(ctx context.Context, bookID string) error {
	if _, err := r.tx.ExecContext(ctx, `
		DELETE FROM append_operations
		WHERE branch_id IN (SELECT id FROM branches WHERE book_id = ?)
	`, bookID); err != nil {
		return fmt.Errorf("delete book append operations: %w", err)
	}
	if _, err := r.tx.ExecContext(ctx, `
		DELETE FROM causal_edges
		WHERE source_event_id IN (
			SELECT event.id FROM events AS event JOIN branches AS branch ON branch.id = event.branch_id WHERE branch.book_id = ?
		)
		OR target_event_id IN (
			SELECT event.id FROM events AS event JOIN branches AS branch ON branch.id = event.branch_id WHERE branch.book_id = ?
		)
	`, bookID, bookID); err != nil {
		return fmt.Errorf("delete book causal edges: %w", err)
	}
	if _, err := r.tx.ExecContext(ctx, `
		UPDATE books SET latest_append_branch_id = NULL, latest_append_event_id = NULL WHERE id = ?
	`, bookID); err != nil {
		return fmt.Errorf("clear book latest append: %w", err)
	}
	// Preserve parent_branch_id and fork_event_id on non-baseline branches so their CHECK constraints stay valid until deletion.
	if _, err := r.tx.ExecContext(ctx, `
		UPDATE branches SET head_event_id = NULL WHERE book_id = ?
	`, bookID); err != nil {
		return fmt.Errorf("detach book branch heads: %w", err)
	}
	if _, err := r.tx.ExecContext(ctx, `
		DELETE FROM events WHERE branch_id IN (SELECT id FROM branches WHERE book_id = ?)
	`, bookID); err != nil {
		return fmt.Errorf("delete book events: %w", err)
	}
	if _, err := r.tx.ExecContext(ctx, `DELETE FROM branches WHERE book_id = ?`, bookID); err != nil {
		return fmt.Errorf("delete book branches: %w", err)
	}
	if _, err := r.tx.ExecContext(ctx, `DELETE FROM books WHERE id = ?`, bookID); err != nil {
		return fmt.Errorf("delete book: %w", err)
	}
	return nil
}
