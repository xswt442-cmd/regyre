package postgres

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
			title = $2,
			description = $3,
			visibility = COALESCE(NULLIF($4, ''), visibility),
			revision = revision + 1,
			change_version = change_version + 1,
			updated_at = GREATEST(updated_at, $5)
		WHERE id = $1
		RETURNING revision
	`, bookID, title, description, visibility, now).Scan(&revision)
	if err != nil {
		return 0, fmt.Errorf("update book: %w", err)
	}
	return revision, nil
}

func (r *repo) UpdateBranch(ctx context.Context, bookID, branchID, name, hypothesis string) (app.Branch, error) {
	branch, err := scanBranchRow(r.tx.QueryRowContext(ctx, `
		UPDATE branches
		SET name = $3, hypothesis = $4
		WHERE book_id = $1 AND id = $2
		RETURNING id, book_id, name, head_event_id, baseline, parent_branch_id, fork_event_id, hypothesis
	`, bookID, branchID, name, hypothesis))
	if err != nil {
		return app.Branch{}, fmt.Errorf("update branch: %w", err)
	}
	return branch, nil
}

func (r *repo) BumpBookRevision(ctx context.Context, bookID string, now time.Time) (int64, error) {
	var revision int64
	err := r.tx.QueryRowContext(ctx, `
		UPDATE books
		SET revision = revision + 1, change_version = change_version + 1, updated_at = GREATEST(updated_at, $2)
		WHERE id = $1
		RETURNING revision
	`, bookID, now).Scan(&revision)
	if err != nil {
		return 0, fmt.Errorf("bump book revision: %w", err)
	}
	return revision, nil
}

func (r *repo) UpdateEvent(ctx context.Context, bookID, eventID string, input app.EventInput) error {
	res, err := r.tx.ExecContext(ctx, `
		UPDATE events
		SET title = $3, body = $4, display_time = NULLIF($5, '')
		WHERE id = $1 AND branch_id IN (SELECT id FROM branches WHERE book_id = $2)
	`, eventID, bookID, input.Title, input.Body, input.DisplayTime)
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
		DELETE FROM event_sources WHERE event_id = $1
	`, eventID); err != nil {
		return fmt.Errorf("replace event sources: %w", err)
	}
	for position, source := range input.Sources {
		if _, err := r.tx.ExecContext(ctx, `
			INSERT INTO event_sources (event_id, position, label, url)
			VALUES ($1, $2, $3, NULLIF($4, ''))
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
			WHERE id = $2

			UNION ALL

			SELECT event.id
			FROM events AS event
			JOIN descendants ON event.predecessor_id = descendants.id
		)
		SELECT
			branch.id, branch.book_id, branch.name, branch.head_event_id,
			branch.baseline, branch.parent_branch_id, branch.fork_event_id, branch.hypothesis
		FROM branches AS branch
		WHERE branch.book_id = $1
		  AND branch.head_event_id IN (SELECT id FROM descendants)
	`, bookID, eventID)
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
			WHERE dependent.book_id = $1
			  AND dependent.id <> $2
			  AND (
				dependent.parent_branch_id = $2
				OR dependent.head_event_id IN (SELECT id FROM events WHERE branch_id = $2)
				OR dependent.fork_event_id IN (SELECT id FROM events WHERE branch_id = $2)
			  )
		)
	`, bookID, branchID).Scan(&hasDependents); err != nil {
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
			updated_at = GREATEST(updated_at, $3),
			latest_append_branch_id = CASE WHEN latest_append_branch_id = $2 THEN NULL ELSE latest_append_branch_id END,
			latest_append_event_id = CASE WHEN latest_append_branch_id = $2 THEN NULL ELSE latest_append_event_id END
		WHERE id = $1
		RETURNING revision
	`, bookID, branchID, now).Scan(&revision)
	if err != nil {
		return 0, fmt.Errorf("prepare branch deletion: %w", err)
	}
	if _, err := r.tx.ExecContext(ctx, `
		DELETE FROM causal_edges
		WHERE source_event_id IN (SELECT id FROM events WHERE branch_id = $1)
		   OR target_event_id IN (SELECT id FROM events WHERE branch_id = $1)
	`, branchID); err != nil {
		return 0, fmt.Errorf("delete branch causal edges: %w", err)
	}
	if _, err := r.tx.ExecContext(ctx, `DELETE FROM append_operations WHERE branch_id = $1`, branchID); err != nil {
		return 0, fmt.Errorf("delete branch append operations: %w", err)
	}
	if _, err := r.tx.ExecContext(ctx, `UPDATE branches SET head_event_id = NULL WHERE id = $1`, branchID); err != nil {
		return 0, fmt.Errorf("detach branch head: %w", err)
	}
	if _, err := r.tx.ExecContext(ctx, `DELETE FROM events WHERE branch_id = $1`, branchID); err != nil {
		return 0, fmt.Errorf("delete branch events: %w", err)
	}
	if _, err := r.tx.ExecContext(ctx, `DELETE FROM branches WHERE book_id = $1 AND id = $2`, bookID, branchID); err != nil {
		return 0, fmt.Errorf("delete branch: %w", err)
	}
	return revision, nil
}

func (r *repo) DeleteBook(ctx context.Context, bookID string) error {
	if _, err := r.tx.ExecContext(ctx, `
		DELETE FROM append_operations
		WHERE branch_id IN (SELECT id FROM branches WHERE book_id = $1)
	`, bookID); err != nil {
		return fmt.Errorf("delete book append operations: %w", err)
	}
	if _, err := r.tx.ExecContext(ctx, `
		DELETE FROM causal_edges
		WHERE source_event_id IN (
			SELECT event.id FROM events AS event JOIN branches AS branch ON branch.id = event.branch_id WHERE branch.book_id = $1
		)
		OR target_event_id IN (
			SELECT event.id FROM events AS event JOIN branches AS branch ON branch.id = event.branch_id WHERE branch.book_id = $1
		)
	`, bookID); err != nil {
		return fmt.Errorf("delete book causal edges: %w", err)
	}
	if _, err := r.tx.ExecContext(ctx, `
		UPDATE books SET latest_append_branch_id = NULL, latest_append_event_id = NULL WHERE id = $1
	`, bookID); err != nil {
		return fmt.Errorf("clear book latest append: %w", err)
	}
	// Preserve parent_branch_id and fork_event_id on non-baseline branches so their CHECK constraints stay valid until deletion.
	if _, err := r.tx.ExecContext(ctx, `
		UPDATE branches SET head_event_id = NULL WHERE book_id = $1
	`, bookID); err != nil {
		return fmt.Errorf("detach book branches: %w", err)
	}
	if _, err := r.tx.ExecContext(ctx, `
		DELETE FROM events WHERE branch_id IN (SELECT id FROM branches WHERE book_id = $1)
	`, bookID); err != nil {
		return fmt.Errorf("delete book events: %w", err)
	}
	if _, err := r.tx.ExecContext(ctx, `DELETE FROM branches WHERE book_id = $1`, bookID); err != nil {
		return fmt.Errorf("delete book branches: %w", err)
	}
	if _, err := r.tx.ExecContext(ctx, `DELETE FROM books WHERE id = $1`, bookID); err != nil {
		return fmt.Errorf("delete book: %w", err)
	}
	return nil
}
