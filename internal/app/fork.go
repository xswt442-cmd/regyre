package app

import (
	"context"
	"fmt"
	"strings"
)

func normalizeForkInput(input ForkInput) (ForkInput, error) {
	input.Name = strings.TrimSpace(input.Name)
	if input.Name == "" {
		return ForkInput{}, fmt.Errorf("%w: branch name is required", ErrInvalid)
	}

	input.Hypothesis = strings.TrimSpace(input.Hypothesis)
	if input.Hypothesis == "" {
		return ForkInput{}, fmt.Errorf("%w: hypothesis is required", ErrInvalid)
	}

	eventID, err := canonicalUUID(strings.TrimSpace(input.EventID))
	if err != nil {
		return ForkInput{}, fmt.Errorf("%w: eventId must be a UUID", ErrInvalid)
	}
	input.EventID = eventID
	return input, nil
}

func (s *Service) Fork(
	ctx context.Context,
	bookID, parentBranchID string,
	input ForkInput,
) (Branch, error) {
	if err := validateUUID("bookId", bookID); err != nil {
		return Branch{}, err
	}
	if err := validateUUID("parentBranchId", parentBranchID); err != nil {
		return Branch{}, err
	}
	input, err := normalizeForkInput(input)
	if err != nil {
		return Branch{}, err
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Branch{}, fmt.Errorf("begin fork: %w", err)
	}
	defer tx.Rollback()

	if _, err := lockBook(ctx, tx, bookID); err != nil {
		return Branch{}, err
	}
	parentBranch, err := loadBranchRecord(ctx, tx, bookID, parentBranchID)
	if err != nil {
		return Branch{}, err
	}
	if parentBranch.HeadEventID == nil {
		return Branch{}, fmt.Errorf("%w: fork event is not visible on the parent branch", ErrOutsideHistory)
	}
	visible, err := isEventVisible(ctx, tx, *parentBranch.HeadEventID, input.EventID)
	if err != nil {
		return Branch{}, err
	}
	if !visible {
		return Branch{}, fmt.Errorf("%w: fork event is not visible on the parent branch", ErrOutsideHistory)
	}

	branch, err := scanBranchRow(tx.QueryRowContext(ctx, `
		INSERT INTO branches (
			book_id,
			name,
			head_event_id,
			baseline,
			parent_branch_id,
			fork_event_id,
			hypothesis
		)
		VALUES ($1, $2, $3, false, $4, $3, $5)
		RETURNING
			id,
			book_id,
			name,
			head_event_id,
			baseline,
			parent_branch_id,
			fork_event_id,
			hypothesis
	`, bookID, input.Name, input.EventID, parentBranchID, input.Hypothesis))
	if err != nil {
		return Branch{}, fmt.Errorf("insert fork branch: %w", err)
	}

	if _, err := tx.ExecContext(ctx, `
		UPDATE books SET updated_at = GREATEST(updated_at, clock_timestamp()) WHERE id = $1
	`, bookID); err != nil {
		return Branch{}, fmt.Errorf("touch book: %w", err)
	}

	if err := tx.Commit(); err != nil {
		return Branch{}, fmt.Errorf("commit fork: %w", err)
	}
	return branch, nil
}
