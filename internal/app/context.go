package app

import (
	"context"
	"fmt"
	"strings"
)

const (
	defaultContextLimit = 50
	maxContextLimit     = 200
)

func normalizeContextInput(input ContextInput) (ContextInput, error) {
	if input.SnapshotHeadID != nil {
		headID, err := canonicalUUID(strings.TrimSpace(*input.SnapshotHeadID))
		if err != nil {
			return ContextInput{}, fmt.Errorf("%w: snapshotHeadId must be a UUID", ErrInvalid)
		}
		input.SnapshotHeadID = &headID
	}

	input.AfterEventID = strings.TrimSpace(input.AfterEventID)
	if input.AfterEventID != "" {
		afterEventID, err := canonicalUUID(input.AfterEventID)
		if err != nil {
			return ContextInput{}, fmt.Errorf("%w: afterEventId must be a UUID", ErrInvalid)
		}
		input.AfterEventID = afterEventID
	}

	input.EventID = strings.TrimSpace(input.EventID)
	if input.EventID != "" {
		eventID, err := canonicalUUID(input.EventID)
		if err != nil {
			return ContextInput{}, fmt.Errorf("%w: eventId must be a UUID", ErrInvalid)
		}
		input.EventID = eventID
	}

	switch {
	case input.Limit == 0:
		input.Limit = defaultContextLimit
	case input.Limit < 0 || input.Limit > maxContextLimit:
		return ContextInput{}, fmt.Errorf(
			"%w: limit must be between 1 and %d",
			ErrInvalid,
			maxContextLimit,
		)
	}

	if input.ExpectedRevision < 0 {
		return ContextInput{}, fmt.Errorf("%w: expectedRevision must be a positive integer", ErrInvalid)
	}

	return input, nil
}

func (s *Service) ReadContext(
	ctx context.Context,
	bookID, branchID string,
	input ContextInput,
) (BranchContext, error) {
	if err := canonicalizeUUID("bookId", &bookID); err != nil {
		return BranchContext{}, err
	}
	if err := canonicalizeUUID("branchId", &branchID); err != nil {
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

	result := BranchContext{
		Lineage:   make([]Branch, 0),
		Events:    make([]Event, 0),
		Causality: make([]CausalEdge, 0),
	}

	err = s.readBookTx(ctx, bookID, func(repo ReadRepo, book Book) error {
		var err error
		result.Revision = book.Revision
		result.Book = ContextBook{
			ID:               book.ID,
			Title:            book.Title,
			Description:      book.Description,
			Visibility:       book.Visibility,
			UpdatedAt:        book.UpdatedAt,
			BaselineBranchID: book.BaselineBranchID,
			ChangeVersion:    book.ChangeVersion,
		}
		result.Branch, err = repo.GetBranch(ctx, bookID, branchID)
		if err != nil {
			return err
		}
		if input.AfterEventID != "" && input.ExpectedRevision == 0 {
			return fmt.Errorf("%w: read the first page again and supply expectedRevision", ErrInvalid)
		}
		if input.ExpectedRevision != 0 && input.ExpectedRevision != result.Revision {
			return &ConflictError{
				CurrentRevision: result.Revision,
				CurrentHeadID:   result.Branch.HeadEventID,
				Message:         "history changed; read the first page again",
			}
		}
		result.Lineage, err = repo.LoadLineage(ctx, branchID)
		if err != nil {
			return err
		}

		currentHeadEventID := result.Branch.HeadEventID
		if input.SnapshotHeadID == nil {
			result.SnapshotHeadID = currentHeadEventID
		} else {
			if currentHeadEventID == nil {
				return fmt.Errorf("%w: snapshot head is not visible on the branch", ErrOutsideHistory)
			}
			if *input.SnapshotHeadID != *currentHeadEventID {
				visible, err := repo.LoadVisibleEventIDs(ctx, *currentHeadEventID)
				if err != nil {
					return err
				}
				if _, ok := visible[*input.SnapshotHeadID]; !ok {
					return fmt.Errorf("%w: snapshot head is not visible on the branch", ErrOutsideHistory)
				}
			}
			result.SnapshotHeadID = input.SnapshotHeadID
		}
		if result.SnapshotHeadID != nil {
			result.Branch.HeadEventID = result.SnapshotHeadID
			if len(result.Lineage) > 0 {
				result.Lineage[len(result.Lineage)-1].HeadEventID = result.SnapshotHeadID
			}
		}

		var orderedIDs []string
		visibleSet := make(map[string]struct{})
		indexByID := make(map[string]int)
		if result.SnapshotHeadID != nil {
			orderedIDs, err = repo.LoadVisibleEventOrder(ctx, *result.SnapshotHeadID)
			if err != nil {
				return err
			}
			visibleSet = make(map[string]struct{}, len(orderedIDs))
			indexByID = make(map[string]int, len(orderedIDs))
			for i, id := range orderedIDs {
				visibleSet[id] = struct{}{}
				indexByID[id] = i
			}
		}

		var visibleForHypotheses map[string]struct{}
		if result.SnapshotHeadID != nil && result.Branch.ParentBranchID != nil {
			visibleForHypotheses = visibleSet
		}
		result.ActiveHypotheses = scopeHypotheses(result.Lineage, visibleForHypotheses)
		if result.Branch.ForkEventID != nil {
			if _, visible := visibleForHypotheses[*result.Branch.ForkEventID]; !visible {
				result.Branch.Hypothesis = ""
			}
		}
		if result.SnapshotHeadID != nil {
			trimContextLineage(&result, visibleSet)
		}

		startIndex := 0
		if input.AfterEventID != "" {
			idx, ok := indexByID[input.AfterEventID]
			if !ok {
				return fmt.Errorf("%w: after event is not visible in the snapshot", ErrOutsideHistory)
			}
			startIndex = idx + 1
		}

		if input.EventID != "" {
			if _, ok := indexByID[input.EventID]; !ok {
				return ErrOutsideHistory
			}
		}

		if result.SnapshotHeadID != nil {
			if err := loadContextPage(ctx, repo, input, orderedIDs, visibleSet, startIndex, &result); err != nil {
				return err
			}
		}

		return nil
	})
	return result, err
}

func trimContextLineage(result *BranchContext, visibleSet map[string]struct{}) {
	for i := range result.Lineage {
		if result.Lineage[i].HeadEventID != nil {
			if _, visible := visibleSet[*result.Lineage[i].HeadEventID]; !visible {
				result.Lineage[i].HeadEventID = nil
			}
		}
		if result.Lineage[i].ForkEventID != nil {
			if _, visible := visibleSet[*result.Lineage[i].ForkEventID]; !visible {
				result.Lineage[i].ForkEventID = nil
			}
		}
	}
	if result.Branch.ForkEventID != nil {
		if _, visible := visibleSet[*result.Branch.ForkEventID]; !visible {
			result.Branch.ForkEventID = nil
		}
	}
}

func loadContextPage(
	ctx context.Context,
	repo ReadRepo,
	input ContextInput,
	orderedIDs []string,
	visibleSet map[string]struct{},
	startIndex int,
	result *BranchContext,
) error {
	endIndex := startIndex + input.Limit
	if endIndex > len(orderedIDs) {
		endIndex = len(orderedIDs)
	}
	var pageIDs []string
	if startIndex < len(orderedIDs) {
		pageIDs = orderedIDs[startIndex:endIndex]
	}

	fetchIDs := make([]string, 0, len(pageIDs)+1)
	seenFetch := make(map[string]struct{}, len(pageIDs)+1)
	for _, id := range pageIDs {
		fetchIDs = append(fetchIDs, id)
		seenFetch[id] = struct{}{}
	}
	if input.EventID != "" {
		if _, ok := seenFetch[input.EventID]; !ok {
			fetchIDs = append(fetchIDs, input.EventID)
			seenFetch[input.EventID] = struct{}{}
		}
	}

	if len(fetchIDs) > 0 {
		loadedEvents, err := repo.LoadEventsByIDs(ctx, fetchIDs)
		if err != nil {
			return err
		}
		eventByID := make(map[string]Event, len(loadedEvents))
		for _, event := range loadedEvents {
			eventByID[event.ID] = event
		}
		for _, id := range pageIDs {
			if event, ok := eventByID[id]; ok {
				result.Events = append(result.Events, event)
			}
		}
		if input.EventID != "" {
			selected, ok := eventByID[input.EventID]
			if !ok {
				return ErrOutsideHistory
			}
			result.SelectedEvent = &selected
		}
	}

	if endIndex < len(orderedIDs) && len(result.Events) > 0 {
		nextAfterEventID := result.Events[len(result.Events)-1].ID
		result.NextAfterEventID = &nextAfterEventID
	}

	if len(fetchIDs) > 0 {
		edges, err := repo.LoadCausalEdgesByTargets(ctx, fetchIDs)
		if err != nil {
			return err
		}
		for _, edge := range edges {
			if _, ok := visibleSet[edge.SourceEventID]; ok {
				result.Causality = append(result.Causality, edge)
			}
		}
	}
	return nil
}
