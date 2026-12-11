package app

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
)

func (s *Service) Append(
	ctx context.Context,
	bookID, branchID string,
	input AppendInput,
) (AppendResult, error) {
	if err := validateUUID("bookId", bookID); err != nil {
		return AppendResult{}, err
	}
	if err := validateUUID("branchId", branchID); err != nil {
		return AppendResult{}, err
	}
	payload, err := json.Marshal(input)
	if err != nil {
		return AppendResult{}, fmt.Errorf("encode append operation: %w", err)
	}
	input, err = normalizeAppendInput(input)
	if err != nil {
		return AppendResult{}, err
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return AppendResult{}, fmt.Errorf("begin append: %w", err)
	}
	defer tx.Rollback()

	var currentHeadID sql.NullString
	err = tx.QueryRowContext(ctx, `
		SELECT head_event_id
		FROM branches
		WHERE id = $1 AND book_id = $2
		FOR UPDATE
	`, branchID, bookID).Scan(&currentHeadID)
	if errors.Is(err, sql.ErrNoRows) {
		return AppendResult{}, ErrNotFound
	}
	if err != nil {
		return AppendResult{}, fmt.Errorf("lock branch: %w", err)
	}

	var existingEventID string
	var payloadMatches bool
	err = tx.QueryRowContext(ctx, `
		SELECT event_id, request_payload = $3::jsonb
		FROM append_operations
		WHERE branch_id = $1 AND operation_id = $2
	`, branchID, input.OperationID, string(payload)).Scan(&existingEventID, &payloadMatches)
	switch {
	case err == nil && payloadMatches:
		event, err := loadEvent(ctx, tx, existingEventID)
		if err != nil {
			return AppendResult{}, err
		}
		if err := tx.Commit(); err != nil {
			return AppendResult{}, fmt.Errorf("commit append replay: %w", err)
		}
		return AppendResult{Event: event, HeadEventID: event.ID}, nil
	case err == nil:
		return AppendResult{}, &ConflictError{CurrentHeadID: nullableString(currentHeadID)}
	case !errors.Is(err, sql.ErrNoRows):
		return AppendResult{}, fmt.Errorf("read append operation: %w", err)
	}

	if !optionalStringsEqual(input.ExpectedHeadID, nullableString(currentHeadID)) {
		return AppendResult{}, &ConflictError{CurrentHeadID: nullableString(currentHeadID)}
	}

	var event Event
	var predecessorID sql.NullString
	var displayTime sql.NullString
	err = tx.QueryRowContext(ctx, `
		INSERT INTO events (
			branch_id,
			predecessor_id,
			title,
			body,
			display_time,
			event_kind
		)
		VALUES ($1, $2, $3, $4, NULLIF($5, ''), 'baseline')
		RETURNING id, branch_id, predecessor_id, title, body, display_time, event_kind
	`, branchID, input.ExpectedHeadID, input.Event.Title, input.Event.Body, input.Event.DisplayTime).Scan(
		&event.ID,
		&event.BranchID,
		&predecessorID,
		&event.Title,
		&event.Body,
		&displayTime,
		&event.Kind,
	)
	if err != nil {
		return AppendResult{}, fmt.Errorf("insert event: %w", err)
	}
	event.PredecessorID = nullableString(predecessorID)
	event.DisplayTime = displayTime.String
	event.Sources = make([]Source, len(input.Event.Sources))
	copy(event.Sources, input.Event.Sources)

	for position, source := range input.Event.Sources {
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO event_sources (event_id, position, label, url)
			VALUES ($1, $2, $3, NULLIF($4, ''))
		`, event.ID, position, source.Label, source.URL); err != nil {
			return AppendResult{}, fmt.Errorf("insert event source: %w", err)
		}
	}

	if _, err := tx.ExecContext(ctx, `
		UPDATE branches SET head_event_id = $1 WHERE id = $2
	`, event.ID, branchID); err != nil {
		return AppendResult{}, fmt.Errorf("advance branch: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `
		UPDATE books SET updated_at = now() WHERE id = $1
	`, bookID); err != nil {
		return AppendResult{}, fmt.Errorf("touch book: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO append_operations (branch_id, operation_id, request_payload, event_id)
		VALUES ($1, $2, $3::jsonb, $4)
	`, branchID, input.OperationID, string(payload), event.ID); err != nil {
		return AppendResult{}, fmt.Errorf("record append operation: %w", err)
	}

	if err := tx.Commit(); err != nil {
		return AppendResult{}, fmt.Errorf("commit append: %w", err)
	}
	return AppendResult{Event: event, HeadEventID: event.ID}, nil
}

func loadEvent(ctx context.Context, tx *sql.Tx, eventID string) (Event, error) {
	var event Event
	var predecessorID sql.NullString
	var displayTime sql.NullString
	err := tx.QueryRowContext(ctx, `
		SELECT id, branch_id, predecessor_id, title, body, display_time, event_kind
		FROM events
		WHERE id = $1
	`, eventID).Scan(
		&event.ID,
		&event.BranchID,
		&predecessorID,
		&event.Title,
		&event.Body,
		&displayTime,
		&event.Kind,
	)
	if err != nil {
		return Event{}, fmt.Errorf("read appended event: %w", err)
	}
	event.PredecessorID = nullableString(predecessorID)
	event.DisplayTime = displayTime.String
	event.Sources = make([]Source, 0)

	rows, err := tx.QueryContext(ctx, `
		SELECT label, COALESCE(url, '')
		FROM event_sources
		WHERE event_id = $1
		ORDER BY position
	`, eventID)
	if err != nil {
		return Event{}, fmt.Errorf("read appended event sources: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var source Source
		if err := rows.Scan(&source.Label, &source.URL); err != nil {
			return Event{}, fmt.Errorf("read appended event source: %w", err)
		}
		event.Sources = append(event.Sources, source)
	}
	if err := rows.Err(); err != nil {
		return Event{}, fmt.Errorf("read appended event sources: %w", err)
	}
	return event, nil
}
