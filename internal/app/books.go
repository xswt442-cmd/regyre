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
	ID               string    `json:"id"`
	Title            string    `json:"title"`
	Description      string    `json:"description"`
	UpdatedAt        time.Time `json:"updatedAt"`
	BaselineBranchID string    `json:"baselineBranchId"`
}

func (s *Service) ListBooks(ctx context.Context) ([]Book, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT id, title, description, updated_at, baseline_branch_id
		FROM books
		ORDER BY updated_at DESC, id
	`)
	if err != nil {
		return nil, fmt.Errorf("list books: %w", err)
	}
	defer rows.Close()

	books := make([]Book, 0)
	for rows.Next() {
		var book Book
		if err := rows.Scan(
			&book.ID,
			&book.Title,
			&book.Description,
			&book.UpdatedAt,
			&book.BaselineBranchID,
		); err != nil {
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
		RETURNING id, title, description, updated_at, baseline_branch_id
	`, bookID, title, description, branchID).Scan(
		&book.ID,
		&book.Title,
		&book.Description,
		&book.UpdatedAt,
		&book.BaselineBranchID,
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

	var book Book
	err := s.db.QueryRowContext(ctx, `
		SELECT id, title, description, updated_at, baseline_branch_id
		FROM books
		WHERE id = $1
	`, bookID).Scan(
		&book.ID,
		&book.Title,
		&book.Description,
		&book.UpdatedAt,
		&book.BaselineBranchID,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return Book{}, ErrNotFound
	}
	if err != nil {
		return Book{}, fmt.Errorf("get book: %w", err)
	}
	return book, nil
}
