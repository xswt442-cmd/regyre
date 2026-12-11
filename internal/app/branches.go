package app

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
)

func (s *Service) ListBranches(ctx context.Context, bookID string) ([]Branch, error) {
	if err := validateUUID("bookId", bookID); err != nil {
		return nil, err
	}

	var bookExists bool
	if err := s.db.QueryRowContext(ctx, `
		SELECT EXISTS (SELECT 1 FROM books WHERE id = $1)
	`, bookID).Scan(&bookExists); err != nil {
		return nil, fmt.Errorf("check book: %w", err)
	}
	if !bookExists {
		return nil, ErrNotFound
	}

	rows, err := s.db.QueryContext(ctx, `
		SELECT id, book_id, name, head_event_id, baseline
		FROM branches
		WHERE book_id = $1
		ORDER BY baseline DESC, name, id
	`, bookID)
	if err != nil {
		return nil, fmt.Errorf("list branches: %w", err)
	}
	defer rows.Close()

	branches := make([]Branch, 0)
	for rows.Next() {
		var branch Branch
		var headEventID sql.NullString
		if err := rows.Scan(
			&branch.ID,
			&branch.BookID,
			&branch.Name,
			&headEventID,
			&branch.Baseline,
		); err != nil {
			return nil, fmt.Errorf("read branch: %w", err)
		}
		branch.HeadEventID = nullableString(headEventID)
		branches = append(branches, branch)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("read branches: %w", err)
	}
	return branches, nil
}

func (s *Service) ReadBranch(ctx context.Context, bookID, branchID string) (History, error) {
	if err := validateUUID("bookId", bookID); err != nil {
		return History{}, err
	}
	if err := validateUUID("branchId", branchID); err != nil {
		return History{}, err
	}

	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{
		Isolation: sql.LevelRepeatableRead,
		ReadOnly:  true,
	})
	if err != nil {
		return History{}, fmt.Errorf("begin read branch: %w", err)
	}
	defer tx.Rollback()

	var history History
	var headEventID sql.NullString
	err = tx.QueryRowContext(ctx, `
		SELECT id, book_id, name, head_event_id, baseline
		FROM branches
		WHERE id = $1 AND book_id = $2
	`, branchID, bookID).Scan(
		&history.Branch.ID,
		&history.Branch.BookID,
		&history.Branch.Name,
		&headEventID,
		&history.Branch.Baseline,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return History{}, ErrNotFound
	}
	if err != nil {
		return History{}, fmt.Errorf("get branch: %w", err)
	}
	history.Branch.HeadEventID = nullableString(headEventID)
	history.Events = make([]Event, 0)

	if headEventID.Valid {
		rows, err := tx.QueryContext(ctx, `
			WITH RECURSIVE lineage AS (
				SELECT id, branch_id, predecessor_id, title, body, display_time, event_kind, 0 AS distance
				FROM events
				WHERE id = $1

				UNION ALL

				SELECT
					event.id,
					event.branch_id,
					event.predecessor_id,
					event.title,
					event.body,
					event.display_time,
					event.event_kind,
					lineage.distance + 1
				FROM events AS event
				JOIN lineage ON event.id = lineage.predecessor_id
			)
			SELECT
				lineage.id,
				lineage.branch_id,
				lineage.predecessor_id,
				lineage.title,
				lineage.body,
				lineage.display_time,
				lineage.event_kind,
				COALESCE((
					SELECT jsonb_agg(
						jsonb_build_object('label', source.label, 'url', source.url)
						ORDER BY source.position
					)
					FROM event_sources AS source
					WHERE source.event_id = lineage.id
				), '[]'::jsonb)
			FROM lineage
			ORDER BY lineage.distance DESC
		`, headEventID.String)
		if err != nil {
			return History{}, fmt.Errorf("read branch events: %w", err)
		}
		defer rows.Close()

		for rows.Next() {
			var event Event
			var predecessorID sql.NullString
			var displayTime sql.NullString
			var sourcesJSON []byte
			if err := rows.Scan(
				&event.ID,
				&event.BranchID,
				&predecessorID,
				&event.Title,
				&event.Body,
				&displayTime,
				&event.Kind,
				&sourcesJSON,
			); err != nil {
				return History{}, fmt.Errorf("read branch event: %w", err)
			}
			event.PredecessorID = nullableString(predecessorID)
			event.DisplayTime = displayTime.String
			event.Sources = make([]Source, 0)
			if err := json.Unmarshal(sourcesJSON, &event.Sources); err != nil {
				return History{}, fmt.Errorf("decode event sources: %w", err)
			}
			history.Events = append(history.Events, event)
		}
		if err := rows.Err(); err != nil {
			return History{}, fmt.Errorf("read branch events: %w", err)
		}
	}

	if err := tx.Commit(); err != nil {
		return History{}, fmt.Errorf("commit read branch: %w", err)
	}
	return history, nil
}
