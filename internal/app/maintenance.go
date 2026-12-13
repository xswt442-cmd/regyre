package app

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
)

type BookEdit struct {
	Title            string `json:"title"`
	Description      string `json:"description"`
	ExpectedRevision int64  `json:"expectedRevision"`
}

type BranchEdit struct {
	Name             string  `json:"name"`
	Hypothesis       string  `json:"hypothesis"`
	ExpectedRevision int64   `json:"expectedRevision"`
	ExpectedHeadID   *string `json:"expectedHeadId"`
}

type EventEdit struct {
	Event              EventInput `json:"event"`
	ExpectedRevision   int64      `json:"expectedRevision"`
	ExpectedHeadID     *string    `json:"expectedHeadId"`
	ConfirmedBranchIDs []string   `json:"confirmedBranchIds,omitempty"`
}

type DeleteInput struct {
	Confirm          bool    `json:"confirm"`
	ExpectedRevision int64   `json:"expectedRevision"`
	ExpectedHeadID   *string `json:"expectedHeadId,omitempty"`
}

type MutationResult struct {
	Revision             int64    `json:"revision"`
	ConfirmationRequired bool     `json:"confirmationRequired"`
	AffectedBranches     []Branch `json:"affectedBranches"`
}

func (s *Service) UpdateBook(
	ctx context.Context,
	bookID string,
	input BookEdit,
) (MutationResult, error) {
	if err := validateUUID("bookId", bookID); err != nil {
		return MutationResult{}, err
	}
	input.Title = strings.TrimSpace(input.Title)
	if input.Title == "" {
		return MutationResult{}, fmt.Errorf("%w: title is required", ErrInvalid)
	}
	if input.ExpectedRevision < 1 {
		return MutationResult{}, fmt.Errorf("%w: read the book again and supply expectedRevision", ErrInvalid)
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return MutationResult{}, fmt.Errorf("begin update book: %w", err)
	}
	defer tx.Rollback()

	revision, err := lockBook(ctx, tx, bookID)
	if err != nil {
		return MutationResult{}, err
	}
	if revision != input.ExpectedRevision {
		return MutationResult{}, &ConflictError{
			CurrentRevision: revision,
			Message:         "history changed; read the book again",
		}
	}

	err = tx.QueryRowContext(ctx, `
		UPDATE books
		SET
			title = $2,
			description = $3,
			revision = revision + 1,
			updated_at = GREATEST(updated_at, clock_timestamp())
		WHERE id = $1
		RETURNING revision
	`, bookID, input.Title, input.Description).Scan(&revision)
	if err != nil {
		return MutationResult{}, fmt.Errorf("update book: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return MutationResult{}, fmt.Errorf("commit update book: %w", err)
	}
	return newMutationResult(revision, false, nil), nil
}

func (s *Service) UpdateBranch(
	ctx context.Context,
	bookID, branchID string,
	input BranchEdit,
) (MutationResult, error) {
	if err := validateUUID("bookId", bookID); err != nil {
		return MutationResult{}, err
	}
	if err := validateUUID("branchId", branchID); err != nil {
		return MutationResult{}, err
	}
	input.Name = strings.TrimSpace(input.Name)
	if input.Name == "" {
		return MutationResult{}, fmt.Errorf("%w: branch name is required", ErrInvalid)
	}
	input.Hypothesis = strings.TrimSpace(input.Hypothesis)
	expectedHeadID, err := normalizeExpectedHeadID(input.ExpectedHeadID)
	if err != nil {
		return MutationResult{}, err
	}
	if input.ExpectedRevision < 1 {
		return MutationResult{}, fmt.Errorf("%w: read the branch again and supply expectedRevision", ErrInvalid)
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return MutationResult{}, fmt.Errorf("begin update branch: %w", err)
	}
	defer tx.Rollback()

	revision, err := lockBook(ctx, tx, bookID)
	if err != nil {
		return MutationResult{}, err
	}
	branch, err := lockBranchRecord(ctx, tx, bookID, branchID)
	if err != nil {
		return MutationResult{}, err
	}
	if conflict := checkMutationVersion(revision, input.ExpectedRevision, branch.HeadEventID); conflict != nil {
		return MutationResult{}, conflict
	}
	if !optionalStringsEqual(expectedHeadID, branch.HeadEventID) {
		return MutationResult{}, &ConflictError{
			CurrentRevision: revision,
			CurrentHeadID:   branch.HeadEventID,
			Message:         "branch head changed; read the branch again",
		}
	}
	if branch.Baseline && input.Hypothesis != "" {
		return MutationResult{}, fmt.Errorf("%w: the baseline branch cannot have a hypothesis", ErrInvalid)
	}
	if !branch.Baseline && input.Hypothesis == "" {
		return MutationResult{}, fmt.Errorf("%w: child branches require a hypothesis", ErrInvalid)
	}

	branch, err = scanBranchRow(tx.QueryRowContext(ctx, `
		UPDATE branches
		SET name = $3, hypothesis = $4
		WHERE book_id = $1 AND id = $2
		RETURNING
			id,
			book_id,
			name,
			head_event_id,
			baseline,
			parent_branch_id,
			fork_event_id,
			hypothesis
	`, bookID, branchID, input.Name, input.Hypothesis))
	if err != nil {
		return MutationResult{}, fmt.Errorf("update branch: %w", err)
	}
	revision, err = bumpBookRevision(ctx, tx, bookID)
	if err != nil {
		return MutationResult{}, err
	}
	if err := tx.Commit(); err != nil {
		return MutationResult{}, fmt.Errorf("commit update branch: %w", err)
	}
	return newMutationResult(revision, false, []Branch{branch}), nil
}

func (s *Service) UpdateEvent(
	ctx context.Context,
	bookID, branchID, eventID string,
	input EventEdit,
) (MutationResult, error) {
	if err := validateUUID("bookId", bookID); err != nil {
		return MutationResult{}, err
	}
	if err := validateUUID("branchId", branchID); err != nil {
		return MutationResult{}, err
	}
	if err := validateUUID("eventId", eventID); err != nil {
		return MutationResult{}, err
	}
	eventInput, err := normalizeEventInput(input.Event)
	if err != nil {
		return MutationResult{}, err
	}
	expectedHeadID, err := normalizeExpectedHeadID(input.ExpectedHeadID)
	if err != nil {
		return MutationResult{}, err
	}
	confirmedBranchIDs, err := normalizeBranchIDSet(input.ConfirmedBranchIDs)
	if err != nil {
		return MutationResult{}, err
	}
	if input.ExpectedRevision < 1 {
		return MutationResult{}, fmt.Errorf("%w: read the branch again and supply expectedRevision", ErrInvalid)
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return MutationResult{}, fmt.Errorf("begin update event: %w", err)
	}
	defer tx.Rollback()

	revision, err := lockBook(ctx, tx, bookID)
	if err != nil {
		return MutationResult{}, err
	}
	branch, err := lockBranchRecord(ctx, tx, bookID, branchID)
	if err != nil {
		return MutationResult{}, err
	}
	if conflict := checkMutationVersion(revision, input.ExpectedRevision, branch.HeadEventID); conflict != nil {
		return MutationResult{}, conflict
	}
	if !optionalStringsEqual(expectedHeadID, branch.HeadEventID) {
		return MutationResult{}, &ConflictError{
			CurrentRevision: revision,
			CurrentHeadID:   branch.HeadEventID,
			Message:         "branch head changed; read the branch again",
		}
	}
	if branch.HeadEventID == nil {
		return MutationResult{}, fmt.Errorf("%w: event is not visible on the branch", ErrOutsideHistory)
	}
	visible, err := isEventVisible(ctx, tx, *branch.HeadEventID, eventID)
	if err != nil {
		return MutationResult{}, err
	}
	if !visible {
		return MutationResult{}, fmt.Errorf("%w: event is not visible on the branch", ErrOutsideHistory)
	}

	affectedBranches, err := readEventAffectedBranches(ctx, tx, bookID, eventID)
	if err != nil {
		return MutationResult{}, err
	}
	if len(affectedBranches) > 1 && !branchConfirmationMatches(affectedBranches, confirmedBranchIDs) {
		return newMutationResult(revision, true, affectedBranches), nil
	}

	if _, err := tx.ExecContext(ctx, `
		UPDATE events
		SET
			title = $3,
			body = $4,
			display_time = NULLIF($5, '')
		WHERE id = $1 AND branch_id IN (
			SELECT id FROM branches WHERE book_id = $2
		)
	`, eventID, bookID, eventInput.Title, eventInput.Body, eventInput.DisplayTime); err != nil {
		return MutationResult{}, fmt.Errorf("update event: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `
		DELETE FROM event_sources WHERE event_id = $1
	`, eventID); err != nil {
		return MutationResult{}, fmt.Errorf("replace event sources: %w", err)
	}
	for position, source := range eventInput.Sources {
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO event_sources (event_id, position, label, url)
			VALUES ($1, $2, $3, NULLIF($4, ''))
		`, eventID, position, source.Label, source.URL); err != nil {
			return MutationResult{}, fmt.Errorf("insert event source: %w", err)
		}
	}

	revision, err = bumpBookRevision(ctx, tx, bookID)
	if err != nil {
		return MutationResult{}, err
	}
	if err := tx.Commit(); err != nil {
		return MutationResult{}, fmt.Errorf("commit update event: %w", err)
	}
	return newMutationResult(revision, false, affectedBranches), nil
}

func (s *Service) DeleteBranch(
	ctx context.Context,
	bookID, branchID string,
	input DeleteInput,
) (MutationResult, error) {
	if err := validateUUID("bookId", bookID); err != nil {
		return MutationResult{}, err
	}
	if err := validateUUID("branchId", branchID); err != nil {
		return MutationResult{}, err
	}
	if !input.Confirm {
		return MutationResult{}, fmt.Errorf("%w: confirm branch deletion", ErrInvalid)
	}
	expectedHeadID, err := normalizeExpectedHeadID(input.ExpectedHeadID)
	if err != nil {
		return MutationResult{}, err
	}
	if input.ExpectedRevision < 1 {
		return MutationResult{}, fmt.Errorf("%w: read the branch again and supply expectedRevision", ErrInvalid)
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return MutationResult{}, fmt.Errorf("begin delete branch: %w", err)
	}
	defer tx.Rollback()

	revision, err := lockBook(ctx, tx, bookID)
	if err != nil {
		return MutationResult{}, err
	}
	branch, err := lockBranchRecord(ctx, tx, bookID, branchID)
	if err != nil {
		return MutationResult{}, err
	}
	if conflict := checkMutationVersion(revision, input.ExpectedRevision, branch.HeadEventID); conflict != nil {
		return MutationResult{}, conflict
	}
	if !optionalStringsEqual(expectedHeadID, branch.HeadEventID) {
		return MutationResult{}, &ConflictError{
			CurrentRevision: revision,
			CurrentHeadID:   branch.HeadEventID,
			Message:         "branch head changed; read the branch again",
		}
	}
	if branch.Baseline {
		return MutationResult{}, fmt.Errorf("%w: the baseline branch cannot be deleted", ErrInvalid)
	}

	var hasDependents bool
	if err := tx.QueryRowContext(ctx, `
		SELECT EXISTS (
			SELECT 1
			FROM branches AS dependent
			WHERE dependent.book_id = $1
			  AND dependent.id <> $2
			  AND (
				dependent.parent_branch_id = $2
				OR dependent.head_event_id IN (
					SELECT id FROM events WHERE branch_id = $2
				)
				OR dependent.fork_event_id IN (
					SELECT id FROM events WHERE branch_id = $2
				)
			  )
		)
	`, bookID, branchID).Scan(&hasDependents); err != nil {
		return MutationResult{}, fmt.Errorf("check branch dependents: %w", err)
	}
	if hasDependents {
		return MutationResult{}, &ConflictError{
			CurrentRevision: revision,
			CurrentHeadID:   branch.HeadEventID,
			Message:         "branch has dependent child branches; delete them first",
		}
	}

	err = tx.QueryRowContext(ctx, `
		UPDATE books
		SET
			revision = revision + 1,
			updated_at = GREATEST(updated_at, clock_timestamp()),
			latest_append_branch_id = CASE
				WHEN latest_append_branch_id = $2 THEN NULL
				ELSE latest_append_branch_id
			END,
			latest_append_event_id = CASE
				WHEN latest_append_branch_id = $2 THEN NULL
				ELSE latest_append_event_id
			END
		WHERE id = $1
		RETURNING revision
	`, bookID, branchID).Scan(&revision)
	if err != nil {
		return MutationResult{}, fmt.Errorf("prepare branch deletion: %w", err)
	}

	if _, err := tx.ExecContext(ctx, `
		DELETE FROM causal_edges
		WHERE source_event_id IN (SELECT id FROM events WHERE branch_id = $1)
		   OR target_event_id IN (SELECT id FROM events WHERE branch_id = $1)
	`, branchID); err != nil {
		return MutationResult{}, fmt.Errorf("delete branch causal edges: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `
		DELETE FROM append_operations WHERE branch_id = $1
	`, branchID); err != nil {
		return MutationResult{}, fmt.Errorf("delete branch append operations: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `
		UPDATE branches SET head_event_id = NULL WHERE id = $1
	`, branchID); err != nil {
		return MutationResult{}, fmt.Errorf("detach branch head: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `
		DELETE FROM events WHERE branch_id = $1
	`, branchID); err != nil {
		return MutationResult{}, fmt.Errorf("delete branch events: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `
		DELETE FROM branches WHERE book_id = $1 AND id = $2
	`, bookID, branchID); err != nil {
		return MutationResult{}, fmt.Errorf("delete branch: %w", err)
	}

	if err := tx.Commit(); err != nil {
		return MutationResult{}, fmt.Errorf("commit delete branch: %w", err)
	}
	return newMutationResult(revision, false, nil), nil
}

func (s *Service) DeleteBook(
	ctx context.Context,
	bookID string,
	input DeleteInput,
) (MutationResult, error) {
	if err := validateUUID("bookId", bookID); err != nil {
		return MutationResult{}, err
	}
	if !input.Confirm {
		return MutationResult{}, fmt.Errorf("%w: confirm book deletion", ErrInvalid)
	}
	if input.ExpectedRevision < 1 {
		return MutationResult{}, fmt.Errorf("%w: read the book again and supply expectedRevision", ErrInvalid)
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return MutationResult{}, fmt.Errorf("begin delete book: %w", err)
	}
	defer tx.Rollback()

	revision, err := lockBook(ctx, tx, bookID)
	if err != nil {
		return MutationResult{}, err
	}
	if conflict := checkMutationVersion(revision, input.ExpectedRevision, nil); conflict != nil {
		return MutationResult{}, conflict
	}

	if _, err := tx.ExecContext(ctx, `
		DELETE FROM append_operations
		WHERE branch_id IN (SELECT id FROM branches WHERE book_id = $1)
	`, bookID); err != nil {
		return MutationResult{}, fmt.Errorf("delete book append operations: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `
		DELETE FROM causal_edges
		WHERE source_event_id IN (
			SELECT event.id
			FROM events AS event
			JOIN branches AS branch ON branch.id = event.branch_id
			WHERE branch.book_id = $1
		)
		OR target_event_id IN (
			SELECT event.id
			FROM events AS event
			JOIN branches AS branch ON branch.id = event.branch_id
			WHERE branch.book_id = $1
		)
	`, bookID); err != nil {
		return MutationResult{}, fmt.Errorf("delete book causal edges: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `
		UPDATE branches
		SET head_event_id = NULL, parent_branch_id = NULL, fork_event_id = NULL
		WHERE book_id = $1
	`, bookID); err != nil {
		return MutationResult{}, fmt.Errorf("detach book branches: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `
		DELETE FROM events
		WHERE branch_id IN (SELECT id FROM branches WHERE book_id = $1)
	`, bookID); err != nil {
		return MutationResult{}, fmt.Errorf("delete book events: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `
		DELETE FROM branches WHERE book_id = $1
	`, bookID); err != nil {
		return MutationResult{}, fmt.Errorf("delete book branches: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `
		DELETE FROM books WHERE id = $1
	`, bookID); err != nil {
		return MutationResult{}, fmt.Errorf("delete book: %w", err)
	}

	if err := tx.Commit(); err != nil {
		return MutationResult{}, fmt.Errorf("commit delete book: %w", err)
	}
	return newMutationResult(revision, false, nil), nil
}

func normalizeExpectedHeadID(value *string) (*string, error) {
	if value == nil {
		return nil, nil
	}
	canonical, err := canonicalUUID(strings.TrimSpace(*value))
	if err != nil {
		return nil, fmt.Errorf("%w: expectedHeadId must be a UUID", ErrInvalid)
	}
	return &canonical, nil
}

func normalizeBranchIDSet(values []string) (map[string]struct{}, error) {
	result := make(map[string]struct{}, len(values))
	for _, value := range values {
		canonical, err := canonicalUUID(strings.TrimSpace(value))
		if err != nil {
			return nil, fmt.Errorf("%w: confirmedBranchIds must contain UUIDs", ErrInvalid)
		}
		result[canonical] = struct{}{}
	}
	return result, nil
}

func checkMutationVersion(
	currentRevision, expectedRevision int64,
	currentHeadID *string,
) *ConflictError {
	if currentRevision == expectedRevision {
		return nil
	}
	return &ConflictError{
		CurrentRevision: currentRevision,
		CurrentHeadID:   currentHeadID,
		Message:         "history changed; read again",
	}
}

func lockBranchRecord(
	ctx context.Context,
	tx *sql.Tx,
	bookID, branchID string,
) (Branch, error) {
	branch, err := scanBranchRow(tx.QueryRowContext(ctx, `
		SELECT
			id,
			book_id,
			name,
			head_event_id,
			baseline,
			parent_branch_id,
			fork_event_id,
			hypothesis
		FROM branches
		WHERE id = $1 AND book_id = $2
		FOR UPDATE
	`, branchID, bookID))
	if errors.Is(err, sql.ErrNoRows) {
		return Branch{}, ErrNotFound
	}
	if err != nil {
		return Branch{}, fmt.Errorf("lock branch: %w", err)
	}
	return branch, nil
}

func bumpBookRevision(ctx context.Context, tx *sql.Tx, bookID string) (int64, error) {
	var revision int64
	err := tx.QueryRowContext(ctx, `
		UPDATE books
		SET
			revision = revision + 1,
			updated_at = GREATEST(updated_at, clock_timestamp())
		WHERE id = $1
		RETURNING revision
	`, bookID).Scan(&revision)
	if err != nil {
		return 0, fmt.Errorf("bump book revision: %w", err)
	}
	return revision, nil
}

func readEventAffectedBranches(
	ctx context.Context,
	tx *sql.Tx,
	bookID, eventID string,
) ([]Branch, error) {
	rows, err := tx.QueryContext(ctx, `
		WITH RECURSIVE visible AS (
			SELECT branch.id AS branch_id, branch.head_event_id AS event_id
			FROM branches AS branch
			WHERE branch.book_id = $1 AND branch.head_event_id IS NOT NULL

			UNION

			SELECT visible.branch_id, event.predecessor_id
			FROM visible
			JOIN events AS event ON event.id = visible.event_id
			WHERE event.predecessor_id IS NOT NULL
		)
		SELECT
			branch.id,
			branch.book_id,
			branch.name,
			branch.head_event_id,
			branch.baseline,
			branch.parent_branch_id,
			branch.fork_event_id,
			branch.hypothesis
		FROM branches AS branch
		JOIN visible ON visible.branch_id = branch.id
		WHERE visible.event_id = $2
		ORDER BY branch.baseline DESC, branch.name, branch.id
	`, bookID, eventID)
	if err != nil {
		return nil, fmt.Errorf("read affected branches: %w", err)
	}
	defer rows.Close()

	branches := make([]Branch, 0)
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
	return branches, nil
}

func branchConfirmationMatches(
	branches []Branch,
	confirmed map[string]struct{},
) bool {
	if len(branches) != len(confirmed) {
		return false
	}
	for _, branch := range branches {
		if _, exists := confirmed[branch.ID]; !exists {
			return false
		}
	}
	return true
}

func newMutationResult(
	revision int64,
	confirmationRequired bool,
	affectedBranches []Branch,
) MutationResult {
	if affectedBranches == nil {
		affectedBranches = make([]Branch, 0)
	}
	return MutationResult{
		Revision:             revision,
		ConfirmationRequired: confirmationRequired,
		AffectedBranches:     affectedBranches,
	}
}
