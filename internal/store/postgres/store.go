package postgres

import (
	"context"
	"database/sql"
	"fmt"

	"github.com/xswt442-cmd/regyre/internal/app"
	"github.com/xswt442-cmd/regyre/internal/store/storeutil"
)

type Store struct {
	db *sql.DB
}

func NewStore(db *sql.DB) *Store {
	return &Store{db: db}
}

func (s *Store) Ping(ctx context.Context) error {
	return s.db.PingContext(ctx)
}

func (s *Store) OwnerSessionEpoch(ctx context.Context) (int64, error) {
	var epoch int64
	if err := s.db.QueryRowContext(ctx, `SELECT epoch FROM owner_session_state WHERE id = 1`).Scan(&epoch); err != nil {
		return 0, fmt.Errorf("read owner session epoch: %w", err)
	}
	return epoch, nil
}

func (s *Store) RotateOwnerSessionEpoch(ctx context.Context) (int64, error) {
	var epoch int64
	if err := s.db.QueryRowContext(ctx, `
		UPDATE owner_session_state
		SET epoch = epoch + 1, updated_at = now()
		WHERE id = 1
		RETURNING epoch
	`).Scan(&epoch); err != nil {
		return 0, fmt.Errorf("rotate owner session epoch: %w", err)
	}
	return epoch, nil
}

func (s *Store) ReadTx(ctx context.Context, fn func(app.ReadRepo) error) error {
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{
		Isolation: sql.LevelRepeatableRead,
		ReadOnly:  true,
	})
	if err != nil {
		return fmt.Errorf("begin read tx: %w", err)
	}
	defer tx.Rollback()

	if err := fn(&repo{tx: tx}); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit read tx: %w", err)
	}
	return nil
}

func (s *Store) WriteTx(ctx context.Context, fn func(app.WriteRepo) error) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin write tx: %w", err)
	}
	defer tx.Rollback()

	if err := fn(&repo{tx: tx}); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit write tx: %w", err)
	}
	return nil
}

type repo struct {
	tx *sql.Tx
}

const bookSelect = `
	SELECT
		book.id,
		book.title,
		book.description,
		book.visibility,
		book.updated_at,
		book.baseline_branch_id,
		book.revision,
		book.change_version,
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

func scanBookRow(scanner interface{ Scan(dest ...any) error }) (app.Book, error) {
	var book app.Book
	var latestBranchID, latestEventID, latestBranchName, latestEventTitle sql.NullString
	if err := scanner.Scan(
		&book.ID,
		&book.Title,
		&book.Description,
		&book.Visibility,
		&book.UpdatedAt,
		&book.BaselineBranchID,
		&book.Revision,
		&book.ChangeVersion,
		&latestBranchID,
		&latestEventID,
		&latestBranchName,
		&latestEventTitle,
	); err != nil {
		return app.Book{}, err
	}
	if latestBranchID.Valid {
		book.LatestAppend = &app.LatestAppend{
			BranchID:   latestBranchID.String,
			BranchName: latestBranchName.String,
			EventID:    latestEventID.String,
			EventTitle: latestEventTitle.String,
		}
	}
	return book, nil
}

func scanBranchRow(scanner interface{ Scan(dest ...any) error }) (app.Branch, error) {
	var branch app.Branch
	var headEventID, parentBranchID, forkEventID sql.NullString
	if err := scanner.Scan(
		&branch.ID,
		&branch.BookID,
		&branch.Name,
		&headEventID,
		&branch.Baseline,
		&parentBranchID,
		&forkEventID,
		&branch.Hypothesis,
	); err != nil {
		return app.Branch{}, err
	}
	branch.HeadEventID = storeutil.NullableString(headEventID)
	branch.ParentBranchID = storeutil.NullableString(parentBranchID)
	branch.ForkEventID = storeutil.NullableString(forkEventID)
	return branch, nil
}
