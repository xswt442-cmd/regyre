package app

import "errors"

var (
	ErrInvalid  = errors.New("invalid input")
	ErrNotFound = errors.New("not found")
)

type ConflictError struct {
	CurrentHeadID *string
}

func (e *ConflictError) Error() string {
	return "branch head conflict"
}
