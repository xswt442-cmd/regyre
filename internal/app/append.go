package app

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
)

const appendSingleEventKey = "event"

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

	batchResult, err := s.appendNormalizedBatch(ctx, bookID, branchID, BatchInput{
		OperationID: input.OperationID, ExpectedRevision: input.ExpectedRevision,
		ExpectedHeadID: input.ExpectedHeadID,
		Events: []BatchEvent{{
			Key:        appendSingleEventKey,
			EventInput: input.Event,
		}},
	}, payload, true)
	if err != nil {
		return AppendResult{}, err
	}
	return AppendResult{
		Event:       batchResult.Events[0],
		HeadEventID: batchResult.HeadEventID,
	}, nil
}

func (s *Service) AppendBatch(
	ctx context.Context,
	bookID, branchID string,
	input BatchInput,
) (BatchResult, error) {
	if err := validateUUID("bookId", bookID); err != nil {
		return BatchResult{}, err
	}
	if err := validateUUID("branchId", branchID); err != nil {
		return BatchResult{}, err
	}
	payload, err := json.Marshal(input)
	if err != nil {
		return BatchResult{}, fmt.Errorf("encode append operation: %w", err)
	}
	input, err = normalizeBatchInput(input)
	if err != nil {
		return BatchResult{}, err
	}
	return s.appendNormalizedBatch(ctx, bookID, branchID, input, payload, false)
}

func (s *Service) appendNormalizedBatch(
	ctx context.Context,
	bookID, branchID string,
	input BatchInput,
	requestPayload []byte,
	single bool,
) (BatchResult, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return BatchResult{}, fmt.Errorf("begin append: %w", err)
	}
	defer tx.Rollback()

	revision, err := lockBook(ctx, tx, bookID)
	if err != nil {
		return BatchResult{}, err
	}
	var currentHeadID sql.NullString
	var baseline bool
	err = tx.QueryRowContext(ctx, `
		SELECT head_event_id, baseline
		FROM branches
		WHERE id = $1 AND book_id = $2
		FOR UPDATE
	`, branchID, bookID).Scan(&currentHeadID, &baseline)
	if errors.Is(err, sql.ErrNoRows) {
		return BatchResult{}, ErrNotFound
	}
	if err != nil {
		return BatchResult{}, fmt.Errorf("lock branch: %w", err)
	}

	var existingEventID string
	var payloadMatches bool
	var storedResult sql.NullString
	err = tx.QueryRowContext(ctx, `
		SELECT event_id, request_payload = $3::jsonb, result::text
		FROM append_operations
		WHERE branch_id = $1 AND operation_id = $2
	`, branchID, input.OperationID, string(requestPayload)).Scan(
		&existingEventID,
		&payloadMatches,
		&storedResult,
	)
	switch {
	case err == nil && payloadMatches:
		result, err := replayAppendResult(ctx, tx, single, existingEventID, storedResult)
		if err != nil {
			return BatchResult{}, err
		}
		if err := tx.Commit(); err != nil {
			return BatchResult{}, fmt.Errorf("commit append replay: %w", err)
		}
		return result, nil
	case err == nil:
		return BatchResult{}, &ConflictError{CurrentRevision: revision, CurrentHeadID: nullableString(currentHeadID)}
	case !errors.Is(err, sql.ErrNoRows):
		return BatchResult{}, fmt.Errorf("read append operation: %w", err)
	}

	if input.ExpectedRevision < 1 {
		return BatchResult{}, fmt.Errorf("%w: read the branch again and supply expectedRevision", ErrInvalid)
	}
	if revision != input.ExpectedRevision {
		return BatchResult{}, &ConflictError{CurrentRevision: revision, CurrentHeadID: nullableString(currentHeadID), Message: "history changed; read the branch again"}
	}
	if !optionalStringsEqual(input.ExpectedHeadID, nullableString(currentHeadID)) {
		return BatchResult{}, &ConflictError{CurrentRevision: revision, CurrentHeadID: nullableString(currentHeadID)}
	}

	visible := make(map[string]struct{})
	if len(input.Causality) > 0 && currentHeadID.Valid {
		visible, err = loadVisibleEventIDs(ctx, tx, currentHeadID.String)
		if err != nil {
			return BatchResult{}, err
		}
	}
	causalityPlan, err := planCausalEdges(input.Events, input.Causality, visible)
	if err != nil {
		return BatchResult{}, err
	}

	eventKind := "speculation"
	if baseline {
		eventKind = "baseline"
	}
	events := make([]Event, 0, len(input.Events))
	eventIDs := make(map[string]string, len(input.Events))
	var predecessorID any
	if currentHeadID.Valid {
		predecessorID = currentHeadID.String
	}
	for _, inputEvent := range input.Events {
		var event Event
		var returnedPredecessorID sql.NullString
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
			VALUES ($1, $2, $3, $4, NULLIF($5, ''), $6)
			RETURNING id, branch_id, predecessor_id, title, body, display_time, event_kind
		`, branchID, predecessorID, inputEvent.Title, inputEvent.Body, inputEvent.DisplayTime, eventKind).Scan(
			&event.ID,
			&event.BranchID,
			&returnedPredecessorID,
			&event.Title,
			&event.Body,
			&displayTime,
			&event.Kind,
		)
		if err != nil {
			return BatchResult{}, fmt.Errorf("insert event: %w", err)
		}
		event.PredecessorID = nullableString(returnedPredecessorID)
		event.DisplayTime = displayTime.String
		event.Sources = make([]Source, len(inputEvent.Sources))
		copy(event.Sources, inputEvent.Sources)

		for position, source := range inputEvent.Sources {
			if _, err := tx.ExecContext(ctx, `
				INSERT INTO event_sources (event_id, position, label, url)
				VALUES ($1, $2, $3, NULLIF($4, ''))
			`, event.ID, position, source.Label, source.URL); err != nil {
				return BatchResult{}, fmt.Errorf("insert event source: %w", err)
			}
		}

		events = append(events, event)
		eventIDs[inputEvent.Key] = event.ID
		predecessorID = event.ID
	}

	causality := make([]CausalEdge, 0, len(causalityPlan))
	for _, planned := range causalityPlan {
		sourceEventID := planned.sourceEventID
		if sourceEventID == "" {
			sourceEventID = eventIDs[planned.sourceKey]
		}
		targetEventID := eventIDs[planned.targetKey]
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO causal_edges (source_event_id, target_event_id, explanation)
			VALUES ($1, $2, $3)
		`, sourceEventID, targetEventID, planned.explanation); err != nil {
			return BatchResult{}, fmt.Errorf("insert causal edge: %w", err)
		}
		causality = append(causality, CausalEdge{
			SourceEventID: sourceEventID,
			TargetEventID: targetEventID,
			Explanation:   planned.explanation,
		})
	}

	headEventID := events[len(events)-1].ID
	if _, err := tx.ExecContext(ctx, `
		UPDATE branches SET head_event_id = $1 WHERE id = $2
	`, headEventID, branchID); err != nil {
		return BatchResult{}, fmt.Errorf("advance branch: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `
		UPDATE books
		SET
			updated_at = GREATEST(updated_at, clock_timestamp()),
			latest_append_branch_id = $2,
			latest_append_event_id = $3
		WHERE id = $1
	`, bookID, branchID, headEventID); err != nil {
		return BatchResult{}, fmt.Errorf("touch book: %w", err)
	}

	result := BatchResult{
		Events:      events,
		EventIDs:    eventIDs,
		HeadEventID: headEventID,
		Causality:   causality,
	}
	var storedResponse any = result
	if single {
		storedResponse = AppendResult{
			Event:       events[0],
			HeadEventID: headEventID,
		}
	}
	resultPayload, err := json.Marshal(storedResponse)
	if err != nil {
		return BatchResult{}, fmt.Errorf("encode append result: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO append_operations (branch_id, operation_id, request_payload, event_id, result)
		VALUES ($1, $2, $3::jsonb, $4, $5::jsonb)
	`, branchID, input.OperationID, string(requestPayload), headEventID, string(resultPayload)); err != nil {
		return BatchResult{}, fmt.Errorf("record append operation: %w", err)
	}

	if err := tx.Commit(); err != nil {
		return BatchResult{}, fmt.Errorf("commit append: %w", err)
	}
	return result, nil
}

func replayAppendResult(
	ctx context.Context,
	tx *sql.Tx,
	single bool,
	eventID string,
	storedResult sql.NullString,
) (BatchResult, error) {
	if storedResult.Valid {
		if single {
			var result AppendResult
			if err := json.Unmarshal([]byte(storedResult.String), &result); err != nil {
				return BatchResult{}, fmt.Errorf("decode append result: %w", err)
			}
			return BatchResult{
				Events:      []Event{result.Event},
				EventIDs:    map[string]string{appendSingleEventKey: result.Event.ID},
				HeadEventID: result.HeadEventID,
				Causality:   make([]CausalEdge, 0),
			}, nil
		}
		var result BatchResult
		if err := json.Unmarshal([]byte(storedResult.String), &result); err != nil {
			return BatchResult{}, fmt.Errorf("decode append result: %w", err)
		}
		return result, nil
	}
	if !single {
		return BatchResult{}, fmt.Errorf("read append operation: batch result is missing")
	}

	event, err := loadEvent(ctx, tx, eventID)
	if err != nil {
		return BatchResult{}, err
	}
	return BatchResult{
		Events:      []Event{event},
		EventIDs:    map[string]string{appendSingleEventKey: event.ID},
		HeadEventID: event.ID,
		Causality:   make([]CausalEdge, 0),
	}, nil
}

func loadVisibleEventIDs(ctx context.Context, tx *sql.Tx, headEventID string) (map[string]struct{}, error) {
	rows, err := tx.QueryContext(ctx, `
		WITH RECURSIVE history AS (
			SELECT id, predecessor_id
			FROM events
			WHERE id = $1

			UNION

			SELECT event.id, event.predecessor_id
			FROM events AS event
			JOIN history ON event.id = history.predecessor_id
		)
		SELECT id
		FROM history
	`, headEventID)
	if err != nil {
		return nil, fmt.Errorf("read visible branch history: %w", err)
	}
	defer rows.Close()

	visible := make(map[string]struct{})
	for rows.Next() {
		var eventID string
		if err := rows.Scan(&eventID); err != nil {
			return nil, fmt.Errorf("read visible event: %w", err)
		}
		visible[eventID] = struct{}{}
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("read visible branch history: %w", err)
	}
	return visible, nil
}

type causalPlan struct {
	sourceEventID string
	sourceKey     string
	targetKey     string
	explanation   string
}

func planCausalEdges(
	events []BatchEvent,
	causality []CausalInput,
	visible map[string]struct{},
) ([]causalPlan, error) {
	keyIndexes := make(map[string]int, len(events))
	for index, event := range events {
		keyIndexes[event.Key] = index
	}

	plans := make([]causalPlan, 0, len(causality))
	seen := make(map[string]struct{}, len(causality))
	for _, causal := range causality {
		targetIndex, exists := keyIndexes[causal.TargetKey]
		if !exists {
			return nil, fmt.Errorf("%w: causality target key %q is not in the batch", ErrInvalid, causal.TargetKey)
		}

		planned := causalPlan{
			targetKey:   causal.TargetKey,
			explanation: causal.Explanation,
		}
		var sourceIdentity string
		if causal.Source.EventID != "" {
			if _, exists := visible[causal.Source.EventID]; !exists {
				return nil, fmt.Errorf(
					"%w: causal source %s is not visible from the expected head",
					ErrOutsideHistory,
					causal.Source.EventID,
				)
			}
			planned.sourceEventID = causal.Source.EventID
			sourceIdentity = "event:" + causal.Source.EventID
		} else {
			sourceIndex, exists := keyIndexes[causal.Source.Key]
			if !exists {
				return nil, fmt.Errorf(
					"%w: causality source key %q is not in the batch",
					ErrInvalid,
					causal.Source.Key,
				)
			}
			if sourceIndex >= targetIndex {
				return nil, fmt.Errorf(
					"%w: causality source key %q must precede target key %q",
					ErrInvalid,
					causal.Source.Key,
					causal.TargetKey,
				)
			}
			planned.sourceKey = causal.Source.Key
			sourceIdentity = "key:" + causal.Source.Key
		}

		edgeIdentity := sourceIdentity + "\x00" + causal.TargetKey
		if _, exists := seen[edgeIdentity]; exists {
			return nil, fmt.Errorf(
				"%w: duplicate causal edge from %s to %s",
				ErrInvalid,
				causal.Source.EventID+causal.Source.Key,
				causal.TargetKey,
			)
		}
		seen[edgeIdentity] = struct{}{}
		plans = append(plans, planned)
	}
	return plans, nil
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
		return Event{}, fmt.Errorf("read event: %w", err)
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
		return Event{}, fmt.Errorf("read event sources: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var source Source
		if err := rows.Scan(&source.Label, &source.URL); err != nil {
			return Event{}, fmt.Errorf("read event source: %w", err)
		}
		event.Sources = append(event.Sources, source)
	}
	if err := rows.Err(); err != nil {
		return Event{}, fmt.Errorf("read event sources: %w", err)
	}
	return event, nil
}
