package app

import (
	"context"
	"fmt"
	"strings"
	"time"
)

func normalizeForkInput(input ForkInput) (ForkInput, error) {
	input.Name = strings.TrimSpace(input.Name)
	if input.Name == "" {
		return ForkInput{}, fmt.Errorf("%w: branch name is required", ErrInvalid)
	}
	if err := validatePersistedText("branch name", input.Name); err != nil {
		return ForkInput{}, err
	}
	if err := validateTextLength("branch name", input.Name, maxShortTextLen); err != nil {
		return ForkInput{}, err
	}

	input.Hypothesis = strings.TrimSpace(input.Hypothesis)
	if input.Hypothesis == "" {
		return ForkInput{}, fmt.Errorf("%w: hypothesis is required", ErrInvalid)
	}
	if err := validatePersistedText("hypothesis", input.Hypothesis); err != nil {
		return ForkInput{}, err
	}
	if err := validateTextLength("hypothesis", input.Hypothesis, maxMediumTextLen); err != nil {
		return ForkInput{}, err
	}

	if input.ExpectedRevision < 0 {
		return ForkInput{}, fmt.Errorf("%w: expectedRevision must be a positive integer", ErrInvalid)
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
	if err := canonicalizeUUID("bookId", &bookID); err != nil {
		return Branch{}, err
	}
	if err := canonicalizeUUID("parentBranchId", &parentBranchID); err != nil {
		return Branch{}, err
	}
	input, err := normalizeForkInput(input)
	if err != nil {
		return Branch{}, err
	}

	now := time.Now().UTC().Truncate(time.Microsecond)
	var created Branch
	err = s.store.WriteTx(ctx, func(repo WriteRepo) error {
		versions, err := repo.LockBook(ctx, bookID)
		if err != nil {
			return err
		}
		parentBranch, err := repo.GetBranch(ctx, bookID, parentBranchID)
		if err != nil {
			return err
		}
		if input.ExpectedRevision > 0 && versions.Revision != input.ExpectedRevision {
			return &ConflictError{
				CurrentRevision: versions.Revision,
				CurrentHeadID:   parentBranch.HeadEventID,
				Message:         "history changed; read the branch again",
			}
		}
		if parentBranch.HeadEventID == nil {
			return fmt.Errorf("%w: fork event is not visible on the parent branch", ErrOutsideHistory)
		}
		visible, err := repo.LoadVisibleEventIDs(ctx, *parentBranch.HeadEventID)
		if err != nil {
			return err
		}
		if _, ok := visible[input.EventID]; !ok {
			return fmt.Errorf("%w: fork event is not visible on the parent branch", ErrOutsideHistory)
		}

		eventID := input.EventID
		created, err = repo.InsertFork(ctx, Branch{
			ID:             newUUID(),
			BookID:         bookID,
			Name:           input.Name,
			HeadEventID:    &eventID,
			Baseline:       false,
			ParentBranchID: &parentBranchID,
			ForkEventID:    &eventID,
			Hypothesis:     input.Hypothesis,
		}, now)
		return err
	})
	return created, err
}
