package app

import (
	"context"
	"encoding/json"
	"fmt"
	"time"
)

const appendSingleEventKey = "event"

func (s *Service) Append(
	ctx context.Context,
	bookID, branchID string,
	input AppendInput,
) (AppendResult, error) {
	if err := canonicalizeUUID("bookId", &bookID); err != nil {
		return AppendResult{}, err
	}
	if err := canonicalizeUUID("branchId", &branchID); err != nil {
		return AppendResult{}, err
	}
	input, err := normalizeAppendInput(input)
	if err != nil {
		return AppendResult{}, err
	}
	payload, err := json.Marshal(input)
	if err != nil {
		return AppendResult{}, fmt.Errorf("encode append operation: %w", err)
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
	if err := canonicalizeUUID("bookId", &bookID); err != nil {
		return BatchResult{}, err
	}
	if err := canonicalizeUUID("branchId", &branchID); err != nil {
		return BatchResult{}, err
	}
	input, err := normalizeBatchInput(input)
	if err != nil {
		return BatchResult{}, err
	}
	payload, err := json.Marshal(input)
	if err != nil {
		return BatchResult{}, fmt.Errorf("encode append operation: %w", err)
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
	now := time.Now().UTC().Truncate(time.Microsecond)
	var finalResult BatchResult

	err := s.store.WriteTx(ctx, func(repo WriteRepo) error {
		versions, err := repo.LockBook(ctx, bookID)
		if err != nil {
			return err
		}
		revision := versions.Revision
		branch, err := repo.LockBranch(ctx, bookID, branchID)
		if err != nil {
			return err
		}

		found, payloadMatches, storedResult, hasStoredResult, err := repo.LookupAppendOperation(
			ctx, branchID, input.OperationID, requestPayload,
		)
		if err != nil {
			return err
		}
		if found {
			if payloadMatches {
				finalResult, err = replayAppendResult(single, storedResult, hasStoredResult, revision, branch.HeadEventID)
				return err
			}
			return &ConflictError{
				CurrentRevision: revision,
				CurrentHeadID:   branch.HeadEventID,
				Message:         "operationId was already used with a different payload",
			}
		}

		if input.ExpectedRevision < 1 {
			return fmt.Errorf("%w: read the branch again and supply expectedRevision", ErrInvalid)
		}
		if revision != input.ExpectedRevision {
			return &ConflictError{
				CurrentRevision: revision,
				CurrentHeadID:   branch.HeadEventID,
				Message:         "history changed; read the branch again",
			}
		}
		if !optionalStringsEqual(input.ExpectedHeadID, branch.HeadEventID) {
			return &ConflictError{CurrentRevision: revision, CurrentHeadID: branch.HeadEventID}
		}

		visible := make(map[string]struct{})
		if len(input.Causality) > 0 && branch.HeadEventID != nil {
			visible, err = repo.LoadVisibleEventIDs(ctx, *branch.HeadEventID)
			if err != nil {
				return err
			}
		}
		causalityPlan, err := planCausalEdges(input.Events, input.Causality, visible)
		if err != nil {
			return err
		}

		eventKind := "speculation"
		if branch.Baseline {
			eventKind = "baseline"
		}
		events := make([]Event, 0, len(input.Events))
		eventIDs := make(map[string]string, len(input.Events))
		var predecessorID *string
		if branch.HeadEventID != nil {
			head := *branch.HeadEventID
			predecessorID = &head
		}
		for _, inputEvent := range input.Events {
			sources := make([]Source, len(inputEvent.Sources))
			copy(sources, inputEvent.Sources)
			event := Event{
				ID:            newUUID(),
				BranchID:      branchID,
				PredecessorID: predecessorID,
				Title:         inputEvent.Title,
				Body:          inputEvent.Body,
				DisplayTime:   inputEvent.DisplayTime,
				Sources:       sources,
				Kind:          eventKind,
			}
			if err := repo.InsertEvent(ctx, event, now); err != nil {
				return err
			}
			events = append(events, event)
			eventIDs[inputEvent.Key] = event.ID
			idCopy := event.ID
			predecessorID = &idCopy
		}

		causality := make([]CausalEdge, 0, len(causalityPlan))
		for _, planned := range causalityPlan {
			sourceEventID := planned.sourceEventID
			if sourceEventID == "" {
				sourceEventID = eventIDs[planned.sourceKey]
			}
			edge := CausalEdge{
				SourceEventID: sourceEventID,
				TargetEventID: eventIDs[planned.targetKey],
				Explanation:   planned.explanation,
			}
			if err := repo.InsertCausalEdge(ctx, edge); err != nil {
				return err
			}
			causality = append(causality, edge)
		}

		headEventID := events[len(events)-1].ID
		if err := repo.UpdateBranchHead(ctx, bookID, branchID, headEventID, now); err != nil {
			return err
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
			return fmt.Errorf("encode append result: %w", err)
		}
		if err := repo.RecordAppendOperation(
			ctx, branchID, input.OperationID, requestPayload, headEventID, resultPayload, now,
		); err != nil {
			return err
		}
		finalResult = result
		return nil
	})
	return finalResult, err
}

func replayAppendResult(
	single bool,
	storedResult []byte,
	hasStoredResult bool,
	currentRevision int64,
	currentHeadID *string,
) (BatchResult, error) {
	if !hasStoredResult {
		return BatchResult{}, &ConflictError{
			CurrentRevision: currentRevision,
			CurrentHeadID:   currentHeadID,
			Message:         "cannot replay historical append without a stored result; read the branch again",
		}
	}
	if single {
		var result AppendResult
		if err := json.Unmarshal(storedResult, &result); err != nil {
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
	if err := json.Unmarshal(storedResult, &result); err != nil {
		return BatchResult{}, fmt.Errorf("decode append result: %w", err)
	}
	return result, nil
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
