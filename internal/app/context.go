package app

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
)

const (
	defaultContextLimit = 50
	maxContextLimit     = 200
)

func normalizeContextInput(input ContextInput) (ContextInput, error) {
	if input.SnapshotHeadID != nil {
		snapshotHeadID, err := canonicalUUID(strings.TrimSpace(*input.SnapshotHeadID))
		if err != nil {
			return ContextInput{}, fmt.Errorf("%w: snapshotHeadId must be a UUID", ErrInvalid)
		}
		input.SnapshotHeadID = &snapshotHeadID
	}

	if strings.TrimSpace(input.AfterEventID) != "" {
		afterEventID, err := canonicalUUID(strings.TrimSpace(input.AfterEventID))
		if err != nil {
			return ContextInput{}, fmt.Errorf("%w: afterEventId must be a UUID", ErrInvalid)
		}
		input.AfterEventID = afterEventID
	} else {
		input.AfterEventID = ""
	}

	if input.EventID != "" {
		eventID, err := canonicalUUID(strings.TrimSpace(input.EventID))
		if err != nil {
			return ContextInput{}, fmt.Errorf("%w: eventId must be a UUID", ErrInvalid)
		}
		input.EventID = eventID
	}

	if input.Limit < 0 {
		return ContextInput{}, fmt.Errorf("%w: limit must not be negative", ErrInvalid)
	}
	if input.Limit == 0 {
		input.Limit = defaultContextLimit
	}
	if input.Limit > maxContextLimit {
		return ContextInput{}, fmt.Errorf(
			"%w: limit must not exceed %d",
			ErrInvalid,
			maxContextLimit,
		)
	}
	return input, nil
}

func loadBookRecord(ctx context.Context, tx *sql.Tx, bookID string) (Book, error) {
	book, err := scanBookRow(tx.QueryRowContext(ctx, bookSelect+`
		WHERE book.id = $1
	`, bookID))
	if errors.Is(err, sql.ErrNoRows) {
		return Book{}, ErrNotFound
	}
	if err != nil {
		return Book{}, fmt.Errorf("get book: %w", err)
	}
	return book, nil
}

func readContextEvents(
	ctx context.Context,
	tx *sql.Tx,
	snapshotHeadID, afterEventID string,
	limit int,
) ([]Event, bool, error) {
	var after any
	if afterEventID != "" {
		after = afterEventID
	}

	rows, err := tx.QueryContext(ctx, eventHistoryCTE+`
		SELECT
			history.id,
			history.branch_id,
			history.predecessor_id,
			history.title,
			history.body,
			history.display_time,
			history.event_kind,
			COALESCE((
				SELECT jsonb_agg(
					jsonb_build_object('label', source.label, 'url', source.url)
					ORDER BY source.position
				)
				FROM event_sources AS source
				WHERE source.event_id = history.id
			), '[]'::jsonb)
		FROM history
		WHERE history.distance < COALESCE((
			SELECT after_history.distance
			FROM history AS after_history
			WHERE after_history.id = $2
		), 2147483647)
		ORDER BY history.distance DESC
		LIMIT $3
	`, snapshotHeadID, after, limit+1)
	if err != nil {
		return nil, false, fmt.Errorf("read branch context events: %w", err)
	}
	defer rows.Close()

	events := make([]Event, 0, limit)
	for rows.Next() {
		event, err := scanEventRow(rows)
		if err != nil {
			return nil, false, fmt.Errorf("read branch context event: %w", err)
		}
		events = append(events, event)
	}
	if err := rows.Err(); err != nil {
		return nil, false, fmt.Errorf("read branch context events: %w", err)
	}

	hasMore := len(events) > limit
	if hasMore {
		events = events[:limit]
	}
	return events, hasMore, nil
}

func (s *Service) ReadContext(
	ctx context.Context,
	bookID, branchID string,
	input ContextInput,
) (BranchContext, error) {
	if err := validateUUID("bookId", bookID); err != nil {
		return BranchContext{}, err
	}
	if err := validateUUID("branchId", branchID); err != nil {
		return BranchContext{}, err
	}
	input, err := normalizeContextInput(input)
	if err != nil {
		return BranchContext{}, err
	}
	if input.AfterEventID != "" && input.SnapshotHeadID == nil {
		return BranchContext{}, fmt.Errorf(
			"%w: snapshotHeadId is required when afterEventId is supplied",
			ErrInvalid,
		)
	}

	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{
		Isolation: sql.LevelRepeatableRead,
		ReadOnly:  true,
	})
	if err != nil {
		return BranchContext{}, fmt.Errorf("begin read branch context: %w", err)
	}
	defer tx.Rollback()

	result := BranchContext{
		Lineage:   make([]Branch, 0),
		Events:    make([]Event, 0),
		Causality: make([]CausalEdge, 0),
	}
	book := &result.Book
	err = tx.QueryRowContext(ctx, `
		SELECT id, title, description, updated_at, baseline_branch_id, revision
		FROM books WHERE id = $1
	`, bookID).Scan(&book.ID, &book.Title, &book.Description, &book.UpdatedAt, &book.BaselineBranchID, &result.Revision)
	if errors.Is(err, sql.ErrNoRows) {
		return BranchContext{}, ErrNotFound
	}
	if err != nil {
		return BranchContext{}, err
	}
	result.Branch, err = loadBranchRecord(ctx, tx, bookID, branchID)
	if err != nil {
		return BranchContext{}, err
	}
	if input.AfterEventID != "" && input.ExpectedRevision == 0 {
		return BranchContext{}, fmt.Errorf("%w: read the first page again and supply expectedRevision", ErrInvalid)
	}
	if input.ExpectedRevision != 0 && input.ExpectedRevision != result.Revision {
		return BranchContext{}, &ConflictError{CurrentRevision: result.Revision, CurrentHeadID: result.Branch.HeadEventID, Message: "history changed; read the first page again"}
	}
	result.Lineage, err = readBranchLineage(ctx, tx, bookID, branchID)
	if err != nil {
		return BranchContext{}, err
	}

	currentHeadEventID := result.Branch.HeadEventID
	if input.SnapshotHeadID == nil {
		result.SnapshotHeadID = currentHeadEventID
	} else {
		if currentHeadEventID == nil {
			return BranchContext{}, fmt.Errorf(
				"%w: snapshot head is not visible on the branch",
				ErrOutsideHistory,
			)
		}
		visible, err := isEventVisible(ctx, tx, *currentHeadEventID, *input.SnapshotHeadID)
		if err != nil {
			return BranchContext{}, err
		}
		if !visible {
			return BranchContext{}, fmt.Errorf(
				"%w: snapshot head is not visible on the branch",
				ErrOutsideHistory,
			)
		}
		result.SnapshotHeadID = input.SnapshotHeadID
	}
	if result.SnapshotHeadID != nil {
		result.Branch.HeadEventID = result.SnapshotHeadID
		if len(result.Lineage) > 0 {
			result.Lineage[len(result.Lineage)-1].HeadEventID = result.SnapshotHeadID
		}
	}
	var visibleForHypotheses map[string]struct{}
	if result.SnapshotHeadID != nil && result.Branch.ParentBranchID != nil {
		visibleForHypotheses, err = loadVisibleEventIDs(ctx, tx, *result.SnapshotHeadID)
		if err != nil {
			return BranchContext{}, err
		}
	}
	result.ActiveHypotheses = scopeHypotheses(result.Lineage, visibleForHypotheses)
	if result.Branch.ForkEventID != nil {
		if _, visible := visibleForHypotheses[*result.Branch.ForkEventID]; !visible {
			result.Branch.Hypothesis = ""
		}
	}

	if input.AfterEventID != "" {
		if result.SnapshotHeadID == nil {
			return BranchContext{}, fmt.Errorf(
				"%w: after event is not visible in the snapshot",
				ErrOutsideHistory,
			)
		}
		visible, err := isEventVisible(
			ctx,
			tx,
			*result.SnapshotHeadID,
			input.AfterEventID,
		)
		if err != nil {
			return BranchContext{}, err
		}
		if !visible {
			return BranchContext{}, fmt.Errorf(
				"%w: after event is not visible in the snapshot",
				ErrOutsideHistory,
			)
		}
	}

	if input.EventID != "" {
		if result.SnapshotHeadID == nil {
			return BranchContext{}, ErrOutsideHistory
		}
		visible, err := isEventVisible(ctx, tx, *result.SnapshotHeadID, input.EventID)
		if err != nil {
			return BranchContext{}, err
		}
		if !visible {
			return BranchContext{}, ErrOutsideHistory
		}
		event, err := loadEvent(ctx, tx, input.EventID)
		if err != nil {
			return BranchContext{}, err
		}
		result.SelectedEvent = &event
	}

	if result.SnapshotHeadID != nil {
		var hasMore bool
		result.Events, hasMore, err = readContextEvents(
			ctx,
			tx,
			*result.SnapshotHeadID,
			input.AfterEventID,
			input.Limit,
		)
		if err != nil {
			return BranchContext{}, err
		}
		if hasMore {
			nextAfterEventID := result.Events[len(result.Events)-1].ID
			result.NextAfterEventID = &nextAfterEventID
		}

		targetEventIDs := make([]string, len(result.Events))
		for index, event := range result.Events {
			targetEventIDs[index] = event.ID
		}
		if result.SelectedEvent != nil {
			targetEventIDs = append(targetEventIDs, result.SelectedEvent.ID)
		}
		result.Causality, err = readVisibleCausalityEdges(
			ctx,
			tx,
			*result.SnapshotHeadID,
			targetEventIDs,
		)
		if err != nil {
			return BranchContext{}, err
		}
	}

	if err := tx.Commit(); err != nil {
		return BranchContext{}, fmt.Errorf("commit read branch context: %w", err)
	}
	return result, nil
}
