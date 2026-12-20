package app

import (
	"fmt"
	"net/url"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"
)

const (
	maxBatchEvents        = 100
	maxBatchCausality     = 500
	maxEventSources       = 50
	maxArchiveBranches    = 500
	maxArchiveEvents      = 20000
	maxArchiveCausalEdges = 50000
	maxShortTextLen       = 500
	maxURLLen             = 2048
	maxMediumTextLen      = 4000
	maxEventBodyLen       = 200000
)

func newUUID() string {
	return uuid.NewString()
}

func validateUUID(field, value string) error {
	_, err := canonicalUUID(value)
	if err != nil {
		return fmt.Errorf("%w: %s must be a UUID", ErrInvalid, field)
	}
	return nil
}

func canonicalizeUUID(field string, value *string) error {
	normalized, err := canonicalUUID(*value)
	if err != nil {
		return fmt.Errorf("%w: %s must be a UUID", ErrInvalid, field)
	}
	*value = normalized
	return nil
}

func canonicalUUID(value string) (string, error) {
	parsed, err := uuid.Parse(value)
	if err != nil {
		return "", ErrInvalid
	}
	return parsed.String(), nil
}

func validatePersistedText(field, value string) error {
	if strings.ContainsRune(value, '\x00') {
		return fmt.Errorf("%w: %s must not contain NUL", ErrInvalid, field)
	}
	return nil
}

func validateTextLength(field, value string, maxLen int) error {
	if utf8.RuneCountInString(value) > maxLen {
		return fmt.Errorf("%w: %s exceeds maximum length of %d characters", ErrInvalid, field, maxLen)
	}
	return nil
}

func normalizeRequiredText(field, value string, maxLen int) (string, error) {
	value = strings.TrimSpace(value)
	if value == "" {
		return "", fmt.Errorf("%w: %s is required", ErrInvalid, field)
	}
	if err := validatePersistedText(field, value); err != nil {
		return "", err
	}
	if err := validateTextLength(field, value, maxLen); err != nil {
		return "", err
	}
	return value, nil
}

func validateOptionalText(field, value string, maxLen int) error {
	if err := validatePersistedText(field, value); err != nil {
		return err
	}
	return validateTextLength(field, value, maxLen)
}

func normalizeAppendInput(input AppendInput) (AppendInput, error) {
	operationID, expectedHeadID, err := normalizeAppendOperation(input.OperationID, input.ExpectedHeadID)
	if err != nil {
		return AppendInput{}, err
	}
	input.OperationID = operationID
	input.ExpectedHeadID = expectedHeadID

	event, err := normalizeEventInput(input.Event)
	if err != nil {
		return AppendInput{}, err
	}
	input.Event = event
	return input, nil
}

func normalizeBatchInput(input BatchInput) (BatchInput, error) {
	operationID, expectedHeadID, err := normalizeAppendOperation(input.OperationID, input.ExpectedHeadID)
	if err != nil {
		return BatchInput{}, err
	}
	input.OperationID = operationID
	input.ExpectedHeadID = expectedHeadID

	if len(input.Events) == 0 {
		return BatchInput{}, fmt.Errorf("%w: at least one event is required", ErrInvalid)
	}
	if len(input.Events) > maxBatchEvents {
		return BatchInput{}, fmt.Errorf("%w: at most %d events are allowed", ErrInvalid, maxBatchEvents)
	}
	if len(input.Causality) > maxBatchCausality {
		return BatchInput{}, fmt.Errorf("%w: at most %d causal edges are allowed", ErrInvalid, maxBatchCausality)
	}

	normalized := input
	normalized.Events = make([]BatchEvent, len(input.Events))
	keys := make(map[string]struct{}, len(input.Events))
	for index, event := range input.Events {
		key, err := normalizeRequiredText("event key", event.Key, maxShortTextLen)
		if err != nil {
			return BatchInput{}, err
		}
		event.Key = key
		if _, exists := keys[event.Key]; exists {
			return BatchInput{}, fmt.Errorf("%w: duplicate event key %q", ErrInvalid, event.Key)
		}
		keys[event.Key] = struct{}{}

		eventInput, err := normalizeEventInput(event.EventInput)
		if err != nil {
			return BatchInput{}, fmt.Errorf("event %q: %w", event.Key, err)
		}
		event.EventInput = eventInput
		normalized.Events[index] = event
	}

	normalized.Causality = make([]CausalInput, len(input.Causality))
	for index, causal := range input.Causality {
		causal.TargetKey = strings.TrimSpace(causal.TargetKey)
		if causal.TargetKey == "" {
			return BatchInput{}, fmt.Errorf("%w: causality targetKey is required", ErrInvalid)
		}
		if err := validatePersistedText("causality targetKey", causal.TargetKey); err != nil {
			return BatchInput{}, err
		}
		explanation, err := normalizeRequiredText("causality explanation", causal.Explanation, maxMediumTextLen)
		if err != nil {
			return BatchInput{}, err
		}
		causal.Explanation = explanation
		causal.Source.EventID = strings.TrimSpace(causal.Source.EventID)
		causal.Source.Key = strings.TrimSpace(causal.Source.Key)
		switch {
		case causal.Source.EventID != "" && causal.Source.Key != "":
			return BatchInput{}, fmt.Errorf("%w: causality source must use eventId or key", ErrInvalid)
		case causal.Source.EventID == "" && causal.Source.Key == "":
			return BatchInput{}, fmt.Errorf("%w: causality source is required", ErrInvalid)
		case causal.Source.EventID != "":
			eventID, err := canonicalUUID(causal.Source.EventID)
			if err != nil {
				return BatchInput{}, fmt.Errorf("%w: causality source eventId must be a UUID", ErrInvalid)
			}
			causal.Source.EventID = eventID
		}
		if err := validatePersistedText("causality source key", causal.Source.Key); err != nil {
			return BatchInput{}, err
		}
		normalized.Causality[index] = causal
	}
	return normalized, nil
}

func normalizeAppendOperation(operationID string, expectedHeadID *string) (string, *string, error) {
	operationID, err := normalizeRequiredText("operationId", operationID, maxShortTextLen)
	if err != nil {
		return "", nil, err
	}
	if expectedHeadID != nil {
		canonical, err := canonicalUUID(strings.TrimSpace(*expectedHeadID))
		if err != nil {
			return "", nil, fmt.Errorf("%w: expectedHeadId must be a UUID", ErrInvalid)
		}
		expectedHeadID = &canonical
	}
	return operationID, expectedHeadID, nil
}

func normalizeEventInput(input EventInput) (EventInput, error) {
	normalized := input
	title, err := normalizeRequiredText("event title", input.Title, maxShortTextLen)
	if err != nil {
		return EventInput{}, err
	}
	normalized.Title = title
	if strings.TrimSpace(input.Body) == "" {
		return EventInput{}, fmt.Errorf("%w: event body is required", ErrInvalid)
	}
	if err := validateOptionalText("event body", input.Body, maxEventBodyLen); err != nil {
		return EventInput{}, err
	}
	normalized.DisplayTime = strings.TrimSpace(input.DisplayTime)
	if err := validateOptionalText("event displayTime", normalized.DisplayTime, maxShortTextLen); err != nil {
		return EventInput{}, err
	}
	if len(input.Sources) > maxEventSources {
		return EventInput{}, fmt.Errorf("%w: at most %d sources are allowed per event", ErrInvalid, maxEventSources)
	}
	normalized.Sources = make([]Source, len(input.Sources))
	for index, source := range input.Sources {
		label, err := normalizeRequiredText("source label", source.Label, maxShortTextLen)
		if err != nil {
			return EventInput{}, err
		}
		source.Label = label
		source.URL = strings.TrimSpace(source.URL)
		if err := validateOptionalText("source URL", source.URL, maxURLLen); err != nil {
			return EventInput{}, err
		}
		if source.URL != "" {
			parsed, err := url.Parse(source.URL)
			if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.Hostname() == "" {
				return EventInput{}, fmt.Errorf("%w: source URL must use http or https", ErrInvalid)
			}
		}
		normalized.Sources[index] = source
	}
	return normalized, nil
}

func optionalStringsEqual(left, right *string) bool {
	if left == nil || right == nil {
		return left == nil && right == nil
	}
	return *left == *right
}
