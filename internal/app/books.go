package app

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"
)

type Service struct {
	db *sql.DB
}

func New(db *sql.DB) *Service {
	return &Service{db: db}
}

type Book struct {
	Revision         int64         `json:"revision"`
	ID               string        `json:"id"`
	Title            string        `json:"title"`
	Description      string        `json:"description"`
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

const bookSelect = `
	SELECT
		book.id,
		book.title,
		book.description,
		book.updated_at,
		book.baseline_branch_id, book.revision,
		book.latest_append_branch_id,
		book.latest_append_event_id,
		latest_branch.name,
		latest_event.title
	FROM books AS book
	LEFT JOIN branches AS latest_branch
		ON latest_branch.id = book.latest_append_branch_id
	LEFT JOIN events AS latest_event
		ON latest_event.id = book.latest_append_event_id
`

type bookScanner interface {
	Scan(dest ...any) error
}

func scanBookRow(scanner bookScanner) (Book, error) {
	var book Book
	var latestBranchID, latestEventID, latestBranchName, latestEventTitle sql.NullString
	if err := scanner.Scan(
		&book.ID,
		&book.Title,
		&book.Description,
		&book.UpdatedAt,
		&book.BaselineBranchID, &book.Revision,
		&latestBranchID,
		&latestEventID,
		&latestBranchName,
		&latestEventTitle,
	); err != nil {
		return Book{}, err
	}
	if latestBranchID.Valid {
		book.LatestAppend = &LatestAppend{
			BranchID:   latestBranchID.String,
			BranchName: latestBranchName.String,
			EventID:    latestEventID.String,
			EventTitle: latestEventTitle.String,
		}
	}
	return book, nil
}

func (s *Service) ListBooks(ctx context.Context) ([]Book, error) {
	rows, err := s.db.QueryContext(ctx, bookSelect+`
		ORDER BY book.updated_at DESC, book.id
	`)
	if err != nil {
		return nil, fmt.Errorf("list books: %w", err)
	}
	defer rows.Close()

	books := make([]Book, 0)
	for rows.Next() {
		book, err := scanBookRow(rows)
		if err != nil {
			return nil, fmt.Errorf("read book: %w", err)
		}
		books = append(books, book)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("read books: %w", err)
	}
	return books, nil
}

func (s *Service) CreateBook(ctx context.Context, title, description string) (Book, error) {
	title = strings.TrimSpace(title)
	if title == "" {
		return Book{}, fmt.Errorf("%w: title is required", ErrInvalid)
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Book{}, fmt.Errorf("begin create book: %w", err)
	}
	defer tx.Rollback()

	var bookID, branchID string
	if err := tx.QueryRowContext(ctx, `
		SELECT gen_random_uuid()::text, gen_random_uuid()::text
	`).Scan(&bookID, &branchID); err != nil {
		return Book{}, fmt.Errorf("generate book IDs: %w", err)
	}

	var book Book
	err = tx.QueryRowContext(ctx, `
		INSERT INTO books (id, title, description, baseline_branch_id)
		VALUES ($1, $2, $3, $4)
		RETURNING id, title, description, updated_at, baseline_branch_id, revision
	`, bookID, title, description, branchID).Scan(
		&book.ID,
		&book.Title,
		&book.Description,
		&book.UpdatedAt,
		&book.BaselineBranchID, &book.Revision,
	)
	if err != nil {
		return Book{}, fmt.Errorf("insert book: %w", err)
	}

	if _, err := tx.ExecContext(ctx, `
		INSERT INTO branches (id, book_id, name, baseline)
		VALUES ($1, $2, 'Baseline', true)
	`, branchID, bookID); err != nil {
		return Book{}, fmt.Errorf("insert baseline branch: %w", err)
	}

	if err := tx.Commit(); err != nil {
		return Book{}, fmt.Errorf("commit create book: %w", err)
	}
	return book, nil
}

func (s *Service) GetBook(ctx context.Context, bookID string) (Book, error) {
	if err := validateUUID("bookId", bookID); err != nil {
		return Book{}, err
	}

	book, err := scanBookRow(s.db.QueryRowContext(ctx, bookSelect+`
		WHERE book.id = $1
	`, bookID))
	if errors.Is(err, sql.ErrNoRows) {
		return Book{}, ErrNotFound
	}
	if err != nil {
		return Book{}, fmt.Errorf("get book: %w", err)
	}
	return book, nil
}

// Lock the book before any branch so edits, forks and appends see one history.
func lockBook(ctx context.Context, tx *sql.Tx, bookID string) (int64, error) {
	var revision int64
	err := tx.QueryRowContext(ctx, "SELECT revision FROM books WHERE id = $1 FOR UPDATE", bookID).Scan(&revision)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, ErrNotFound
	}
	return revision, err
}
