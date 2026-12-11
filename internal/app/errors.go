package app

import "errors"

var (
	ErrInvalid        = errors.New("invalid input")
	ErrNotFound       = errors.New("not found")
	ErrOutsideHistory = errors.New("reference is outside the branch history")
)

type ConflictError struct {
	CurrentHeadID *string
}

func (e *ConflictError) Error() string {
	return "branch head conflict"
}
