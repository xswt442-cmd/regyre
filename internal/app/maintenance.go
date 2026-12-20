package app

import (
	"context"
	"fmt"
	"strings"
	"time"
)

type BookEdit struct {
	Title            string `json:"title"`
	Description      string `json:"description"`
	Visibility       string `json:"visibility,omitempty"`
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
	Confirm               bool    `json:"confirm"`
	ExpectedRevision      int64   `json:"expectedRevision"`
	ExpectedChangeVersion int64   `json:"expectedChangeVersion,omitempty"`
	ExpectedHeadID        *string `json:"expectedHeadId,omitempty"`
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
	if err := canonicalizeUUID("bookId", &bookID); err != nil {
		return MutationResult{}, err
	}
	input.Title = strings.TrimSpace(input.Title)
	if input.Title == "" {
		return MutationResult{}, fmt.Errorf("%w: title is required", ErrInvalid)
	}
	if err := validatePersistedText("title", input.Title); err != nil {
		return MutationResult{}, err
	}
	if err := validateTextLength("title", input.Title, maxShortTextLen); err != nil {
		return MutationResult{}, err
	}
	if err := validatePersistedText("description", input.Description); err != nil {
		return MutationResult{}, err
	}
	if err := validateTextLength("description", input.Description, maxMediumTextLen); err != nil {
		return MutationResult{}, err
	}
	input.Visibility = strings.TrimSpace(input.Visibility)
	if input.Visibility != "" && input.Visibility != "private" && input.Visibility != "public" {
		return MutationResult{}, fmt.Errorf("%w: visibility must be private or public", ErrInvalid)
	}
	if input.ExpectedRevision < 1 {
		return MutationResult{}, fmt.Errorf("%w: read the book again and supply expectedRevision", ErrInvalid)
	}

	now := time.Now().UTC().Truncate(time.Microsecond)
	var revision int64
	err := s.store.WriteTx(ctx, func(repo WriteRepo) error {
		versions, err := repo.LockBook(ctx, bookID)
		if err != nil {
			return err
		}
		currentRev := versions.Revision
		if currentRev != input.ExpectedRevision {
			return &ConflictError{
				CurrentRevision: currentRev,
				Message:         "history changed; read the book again",
			}
		}
		revision, err = repo.UpdateBook(ctx, bookID, input.Title, input.Description, input.Visibility, now)
		return err
	})
	if err != nil {
		return MutationResult{}, err
	}
	return newMutationResult(revision, false, nil), nil
}

func (s *Service) UpdateBranch(
	ctx context.Context,
	bookID, branchID string,
	input BranchEdit,
) (MutationResult, error) {
	if err := canonicalizeUUID("bookId", &bookID); err != nil {
		return MutationResult{}, err
	}
	if err := canonicalizeUUID("branchId", &branchID); err != nil {
		return MutationResult{}, err
	}
	input.Name = strings.TrimSpace(input.Name)
	if input.Name == "" {
		return MutationResult{}, fmt.Errorf("%w: branch name is required", ErrInvalid)
	}
	if err := validatePersistedText("branch name", input.Name); err != nil {
		return MutationResult{}, err
	}
	if err := validateTextLength("branch name", input.Name, maxShortTextLen); err != nil {
		return MutationResult{}, err
	}
	input.Hypothesis = strings.TrimSpace(input.Hypothesis)
	if err := validatePersistedText("hypothesis", input.Hypothesis); err != nil {
		return MutationResult{}, err
	}
	if err := validateTextLength("hypothesis", input.Hypothesis, maxMediumTextLen); err != nil {
		return MutationResult{}, err
	}
	expectedHeadID, err := normalizeExpectedHeadID(input.ExpectedHeadID)
	if err != nil {
		return MutationResult{}, err
	}
	if input.ExpectedRevision < 1 {
		return MutationResult{}, fmt.Errorf("%w: read the branch again and supply expectedRevision", ErrInvalid)
	}

	now := time.Now().UTC().Truncate(time.Microsecond)
	var revision int64
	var updatedBranch Branch
	err = s.store.WriteTx(ctx, func(repo WriteRepo) error {
		versions, err := repo.LockBook(ctx, bookID)
		if err != nil {
			return err
		}
		currentRev := versions.Revision
		branch, err := repo.LockBranch(ctx, bookID, branchID)
		if err != nil {
			return err
		}
		if conflict := checkMutationVersion(currentRev, input.ExpectedRevision, branch.HeadEventID); conflict != nil {
			return conflict
		}
		if !optionalStringsEqual(expectedHeadID, branch.HeadEventID) {
			return &ConflictError{
				CurrentRevision: currentRev,
				CurrentHeadID:   branch.HeadEventID,
				Message:         "branch head changed; read the branch again",
			}
		}
		if branch.Baseline && input.Hypothesis != "" {
			return fmt.Errorf("%w: the baseline branch cannot have a hypothesis", ErrInvalid)
		}
		if !branch.Baseline && input.Hypothesis == "" {
			return fmt.Errorf("%w: child branches require a hypothesis", ErrInvalid)
		}
		updatedBranch, err = repo.UpdateBranch(ctx, bookID, branchID, input.Name, input.Hypothesis)
		if err != nil {
			return err
		}
		revision, err = repo.BumpBookRevision(ctx, bookID, now)
		return err
	})
	if err != nil {
		return MutationResult{}, err
	}
	return newMutationResult(revision, false, []Branch{updatedBranch}), nil
}

func (s *Service) UpdateEvent(
	ctx context.Context,
	bookID, branchID, eventID string,
	input EventEdit,
) (MutationResult, error) {
	if err := canonicalizeUUID("bookId", &bookID); err != nil {
		return MutationResult{}, err
	}
	if err := canonicalizeUUID("branchId", &branchID); err != nil {
		return MutationResult{}, err
	}
	if err := canonicalizeUUID("eventId", &eventID); err != nil {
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

	now := time.Now().UTC().Truncate(time.Microsecond)
	var result MutationResult
	err = s.store.WriteTx(ctx, func(repo WriteRepo) error {
		versions, err := repo.LockBook(ctx, bookID)
		if err != nil {
			return err
		}
		revision := versions.Revision
		branch, err := repo.LockBranch(ctx, bookID, branchID)
		if err != nil {
			return err
		}
		if conflict := checkMutationVersion(revision, input.ExpectedRevision, branch.HeadEventID); conflict != nil {
			return conflict
		}
		if !optionalStringsEqual(expectedHeadID, branch.HeadEventID) {
			return &ConflictError{
				CurrentRevision: revision,
				CurrentHeadID:   branch.HeadEventID,
				Message:         "branch head changed; read the branch again",
			}
		}
		if branch.HeadEventID == nil {
			return fmt.Errorf("%w: event is not visible on the branch", ErrOutsideHistory)
		}
		visible, err := repo.LoadVisibleEventIDs(ctx, *branch.HeadEventID)
		if err != nil {
			return err
		}
		if _, ok := visible[eventID]; !ok {
			return fmt.Errorf("%w: event is not visible on the branch", ErrOutsideHistory)
		}

		affectedBranches, err := repo.ListImpactedBranches(ctx, bookID, eventID)
		if err != nil {
			return err
		}
		if len(affectedBranches) > 1 && !branchConfirmationMatches(affectedBranches, confirmedBranchIDs) {
			result = newMutationResult(revision, true, affectedBranches)
			return nil
		}

		if err := repo.UpdateEvent(ctx, bookID, eventID, eventInput); err != nil {
			return err
		}
		revision, err = repo.BumpBookRevision(ctx, bookID, now)
		if err != nil {
			return err
		}
		result = newMutationResult(revision, false, affectedBranches)
		return nil
	})
	if err != nil {
		return MutationResult{}, err
	}
	return result, nil
}

func (s *Service) DeleteBranch(
	ctx context.Context,
	bookID, branchID string,
	input DeleteInput,
) (MutationResult, error) {
	if err := canonicalizeUUID("bookId", &bookID); err != nil {
		return MutationResult{}, err
	}
	if err := canonicalizeUUID("branchId", &branchID); err != nil {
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

	now := time.Now().UTC().Truncate(time.Microsecond)
	var revision int64
	err = s.store.WriteTx(ctx, func(repo WriteRepo) error {
		versions, err := repo.LockBook(ctx, bookID)
		if err != nil {
			return err
		}
		currentRev := versions.Revision
		branch, err := repo.LockBranch(ctx, bookID, branchID)
		if err != nil {
			return err
		}
		if conflict := checkMutationVersion(currentRev, input.ExpectedRevision, branch.HeadEventID); conflict != nil {
			return conflict
		}
		if !optionalStringsEqual(expectedHeadID, branch.HeadEventID) {
			return &ConflictError{
				CurrentRevision: currentRev,
				CurrentHeadID:   branch.HeadEventID,
				Message:         "branch head changed; read the branch again",
			}
		}
		if branch.Baseline {
			return fmt.Errorf("%w: the baseline branch cannot be deleted", ErrInvalid)
		}
		hasDependents, err := repo.HasDependentBranches(ctx, bookID, branchID)
		if err != nil {
			return err
		}
		if hasDependents {
			return &ConflictError{
				CurrentRevision: currentRev,
				CurrentHeadID:   branch.HeadEventID,
				Message:         "branch has dependent child branches; delete them first",
			}
		}
		revision, err = repo.DeleteBranch(ctx, bookID, branchID, now)
		return err
	})
	if err != nil {
		return MutationResult{}, err
	}
	return newMutationResult(revision, false, nil), nil
}

func (s *Service) DeleteBook(
	ctx context.Context,
	bookID string,
	input DeleteInput,
) (MutationResult, error) {
	if err := canonicalizeUUID("bookId", &bookID); err != nil {
		return MutationResult{}, err
	}
	if !input.Confirm {
		return MutationResult{}, fmt.Errorf("%w: confirm book deletion", ErrInvalid)
	}
	if input.ExpectedRevision < 1 {
		return MutationResult{}, fmt.Errorf("%w: read the book again and supply expectedRevision", ErrInvalid)
	}
	if input.ExpectedChangeVersion < 1 {
		return MutationResult{}, fmt.Errorf("%w: read the book again and supply expectedChangeVersion", ErrInvalid)
	}

	var revision int64
	err := s.store.WriteTx(ctx, func(repo WriteRepo) error {
		versions, err := repo.LockBook(ctx, bookID)
		if err != nil {
			return err
		}
		revision = versions.Revision
		if conflict := checkMutationVersion(revision, input.ExpectedRevision, nil); conflict != nil {
			conflict.CurrentChangeVersion = versions.ChangeVersion
			return conflict
		}
		if versions.ChangeVersion != input.ExpectedChangeVersion {
			return &ConflictError{
				CurrentRevision:      revision,
				CurrentChangeVersion: versions.ChangeVersion,
				Message:              "book history or branches changed; read the book again before deleting",
			}
		}
		return repo.DeleteBook(ctx, bookID)
	})
	if err != nil {
		return MutationResult{}, err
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
