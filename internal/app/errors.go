package app

import "errors"

var (
	ErrInvalid        = errors.New("invalid input")
	ErrNotFound       = errors.New("not found")
	ErrOutsideHistory = errors.New("reference is outside the branch history")
	ErrUnauthorized   = errors.New("owner session required")
)

type ConflictError struct {
	CurrentRevision      int64
	CurrentChangeVersion int64
	Message              string
	CurrentHeadID        *string
}

func (e *ConflictError) Error() string {
	if e.Message != "" {
		return e.Message
	}
	return "branch head conflict"
}
