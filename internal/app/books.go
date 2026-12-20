package app

import (
	"context"
	"fmt"
	"strings"
	"time"
)

type Service struct {
	store Store
}

func New(store Store) *Service {
	return &Service{store: store}
}

type Book struct {
	Revision         int64         `json:"revision"`
	ChangeVersion    int64         `json:"changeVersion"`
	ID               string        `json:"id"`
	Title            string        `json:"title"`
	Description      string        `json:"description"`
	Visibility       string        `json:"visibility"`
	UpdatedAt        time.Time     `json:"updatedAt"`
	BaselineBranchID string        `json:"baselineBranchId"`
	LatestAppend     *LatestAppend `json:"latestAppend"`
}

type LatestAppend struct {
	BranchID   string `json:"branchId"`
	BranchName string `json:"branchName"`
	EventID    string `json:"eventId"`
	EventTitle string `json:"eventTitle"`
}

func (s *Service) ListBooks(ctx context.Context) ([]Book, error) {
	var books []Book
	publicOnly := ctx.Value(publicReadKey{}) == true
	err := s.store.ReadTx(ctx, func(repo ReadRepo) error {
		var err error
		books, err = repo.ListBooks(ctx, publicOnly)
		return err
	})
	return books, err
}

func (s *Service) CreateBook(ctx context.Context, title, description string) (Book, error) {
	title = strings.TrimSpace(title)
	if title == "" {
		return Book{}, fmt.Errorf("%w: title is required", ErrInvalid)
	}
	if err := validatePersistedText("title", title); err != nil {
		return Book{}, err
	}
	if err := validateTextLength("title", title, maxShortTextLen); err != nil {
		return Book{}, err
	}
	if err := validatePersistedText("description", description); err != nil {
		return Book{}, err
	}
	if err := validateTextLength("description", description, maxMediumTextLen); err != nil {
		return Book{}, err
	}

	now := time.Now().UTC().Truncate(time.Microsecond)
	bookID := newUUID()
	branchID := newUUID()
	book := Book{
		Revision:         1,
		ChangeVersion:    1,
		ID:               bookID,
		Title:            title,
		Description:      description,
		Visibility:       "private",
		UpdatedAt:        now,
		BaselineBranchID: branchID,
	}
	baseline := Branch{
		ID:       branchID,
		BookID:   bookID,
		Name:     "Baseline",
		Baseline: true,
	}

	var created Book
	err := s.store.WriteTx(ctx, func(repo WriteRepo) error {
		var err error
		created, err = repo.CreateBookAndBaseline(ctx, book, baseline, now)
		return err
	})
	return created, err
}

func (s *Service) GetBook(ctx context.Context, bookID string) (Book, error) {
	if err := canonicalizeUUID("bookId", &bookID); err != nil {
		return Book{}, err
	}
	var result Book
	err := s.readBookTx(ctx, bookID, func(_ ReadRepo, book Book) error {
		result = book
		return nil
	})
	return result, err
}
