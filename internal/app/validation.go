package app

import (
	"database/sql"
	"fmt"
	"net/url"
	"strings"

	"github.com/jackc/pgx/v5/pgtype"
)

func validateUUID(field, value string) error {
	_, err := canonicalUUID(value)
	if err != nil {
		return fmt.Errorf("%w: %s must be a UUID", ErrInvalid, field)
	}
	return nil
}

func canonicalUUID(value string) (string, error) {
	var id pgtype.UUID
	if err := id.Scan(value); err != nil || !id.Valid {
		return "", ErrInvalid
	}
	return id.String(), nil
}

func normalizeAppendInput(input AppendInput) (AppendInput, error) {
	if strings.TrimSpace(input.OperationID) == "" {
		return AppendInput{}, fmt.Errorf("%w: operationId is required", ErrInvalid)
	}
	if input.ExpectedHeadID != nil {
		expectedHeadID, err := canonicalUUID(*input.ExpectedHeadID)
		if err != nil {
			return AppendInput{}, fmt.Errorf("%w: expectedHeadId must be a UUID", ErrInvalid)
		}
		input.ExpectedHeadID = &expectedHeadID
	}

	normalized := input
	normalized.Event.Title = strings.TrimSpace(input.Event.Title)
	if normalized.Event.Title == "" {
		return AppendInput{}, fmt.Errorf("%w: event title is required", ErrInvalid)
	}
	if strings.TrimSpace(input.Event.Body) == "" {
		return AppendInput{}, fmt.Errorf("%w: event body is required", ErrInvalid)
	}
	normalized.Event.DisplayTime = strings.TrimSpace(input.Event.DisplayTime)
	normalized.Event.Sources = make([]Source, len(input.Event.Sources))
	for index, source := range input.Event.Sources {
		source.Label = strings.TrimSpace(source.Label)
		source.URL = strings.TrimSpace(source.URL)
		if source.Label == "" {
			return AppendInput{}, fmt.Errorf("%w: source label is required", ErrInvalid)
		}
		if source.URL != "" {
			parsed, err := url.Parse(source.URL)
			if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.Host == "" {
				return AppendInput{}, fmt.Errorf("%w: source URL must use http or https", ErrInvalid)
			}
		}
		normalized.Event.Sources[index] = source
	}
	return normalized, nil
}

func nullableString(value sql.NullString) *string {
	if !value.Valid {
		return nil
	}
	result := value.String
	return &result
}

func optionalStringsEqual(left, right *string) bool {
	if left == nil || right == nil {
		return left == nil && right == nil
	}
	return *left == *right
}
