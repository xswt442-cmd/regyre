package sqlite

import (
	"context"
	"database/sql"
	"fmt"

	"github.com/pressly/goose/v3"
)

func migration00005() *goose.Migration {
	return goose.NewGoMigration(
		5,
		&goose.GoFunc{RunDB: migrate00005Up},
		&goose.GoFunc{RunDB: migrate00005Down},
	)
}

func runSQLiteRebuild(ctx context.Context, db *sql.DB, verifyFK bool, statements []string) error {
	// goose v3 holds one *sql.Conn while invoking RunDB; on MaxOpenConns(1)
	// pools (e.g. :memory: with cache=shared), briefly allow a second conn so
	// db.Conn(ctx) can acquire an exclusive connection without deadlocking.
	if db.Stats().MaxOpenConnections == 1 {
		db.SetMaxOpenConns(2)
		defer db.SetMaxOpenConns(1)
	}
	conn, err := db.Conn(ctx)
	if err != nil {
		return fmt.Errorf("acquire sqlite migration connection: %w", err)
	}
	defer conn.Close()

	if _, err := conn.ExecContext(ctx, "PRAGMA foreign_keys = OFF"); err != nil {
		return fmt.Errorf("disable sqlite foreign_keys: %w", err)
	}
	defer func() {
		_, _ = conn.ExecContext(context.Background(), "PRAGMA foreign_keys = ON")
	}()

	if _, err := conn.ExecContext(ctx, "BEGIN IMMEDIATE"); err != nil {
		return fmt.Errorf("begin sqlite rebuild transaction: %w", err)
	}
	committed := false
	defer func() {
		if !committed {
			_, _ = conn.ExecContext(context.Background(), "ROLLBACK")
		}
	}()

	for _, stmt := range statements {
		if _, err := conn.ExecContext(ctx, stmt); err != nil {
			return fmt.Errorf("execute sqlite rebuild statement: %w", err)
		}
	}

	if verifyFK {
		rows, err := conn.QueryContext(ctx, "PRAGMA foreign_key_check")
		if err != nil {
			return fmt.Errorf("sqlite foreign_key_check: %w", err)
		}
		violations := 0
		for rows.Next() {
			violations++
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return fmt.Errorf("read sqlite foreign_key_check: %w", err)
		}
		if violations > 0 {
			return fmt.Errorf("sqlite migration 00005 foreign_key_check found %d violations", violations)
		}
	}

	if _, err := conn.ExecContext(ctx, "COMMIT"); err != nil {
		return fmt.Errorf("commit sqlite rebuild transaction: %w", err)
	}
	committed = true
	return nil
}

func migrate00005Up(ctx context.Context, db *sql.DB) error {
	return runSQLiteRebuild(ctx, db, true, []string{
		`CREATE UNIQUE INDEX IF NOT EXISTS events_branch_id_id_key ON events (branch_id, id)`,
		`CREATE TABLE books_new (
			id TEXT PRIMARY KEY CHECK (length(id) = 36),
			title TEXT NOT NULL CHECK (length(trim(title)) > 0),
			description TEXT NOT NULL DEFAULT '',
			created_at TEXT NOT NULL,
			updated_at TEXT NOT NULL,
			baseline_branch_id TEXT NOT NULL CHECK (length(baseline_branch_id) = 36),
			latest_append_branch_id TEXT CHECK (latest_append_branch_id IS NULL OR length(latest_append_branch_id) = 36),
			latest_append_event_id TEXT CHECK (latest_append_event_id IS NULL OR length(latest_append_event_id) = 36),
			revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
			visibility TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'public')),
			change_version INTEGER NOT NULL DEFAULT 1 CHECK (change_version > 0),
			CHECK (
				(latest_append_branch_id IS NULL AND latest_append_event_id IS NULL)
				OR (latest_append_branch_id IS NOT NULL AND latest_append_event_id IS NOT NULL)
			),
			FOREIGN KEY (baseline_branch_id, id)
				REFERENCES branches (id, book_id)
				DEFERRABLE INITIALLY DEFERRED,
			FOREIGN KEY (latest_append_branch_id, id)
				REFERENCES branches (id, book_id)
				DEFERRABLE INITIALLY DEFERRED,
			FOREIGN KEY (latest_append_branch_id, latest_append_event_id)
				REFERENCES events (branch_id, id)
				DEFERRABLE INITIALLY DEFERRED
		)`,
		`INSERT INTO books_new (
			id, title, description, created_at, updated_at, baseline_branch_id,
			latest_append_branch_id, latest_append_event_id, revision, visibility, change_version
		)
		SELECT
			id, title, description, created_at, updated_at, baseline_branch_id,
			latest_append_branch_id, latest_append_event_id, revision, visibility, change_version
		FROM books`,
		`DROP TABLE books`,
		`ALTER TABLE books_new RENAME TO books`,
		`CREATE TABLE append_operations_new (
			branch_id TEXT NOT NULL REFERENCES branches (id),
			operation_id TEXT NOT NULL CHECK (length(trim(operation_id)) > 0),
			request_payload TEXT NOT NULL CHECK (json_valid(request_payload) AND json_type(request_payload) = 'object'),
			event_id TEXT NOT NULL UNIQUE REFERENCES events (id),
			result TEXT CHECK (result IS NULL OR (json_valid(result) AND json_type(result) = 'object')),
			created_at TEXT NOT NULL,
			PRIMARY KEY (branch_id, operation_id)
		)`,
		`INSERT INTO append_operations_new (
			branch_id, operation_id, request_payload, event_id, result, created_at
		)
		SELECT
			branch_id, operation_id, request_payload, event_id, result, created_at
		FROM append_operations`,
		`DROP TABLE append_operations`,
		`ALTER TABLE append_operations_new RENAME TO append_operations`,
	})
}

func migrate00005Down(ctx context.Context, db *sql.DB) error {
	return runSQLiteRebuild(ctx, db, false, []string{
		`CREATE TABLE append_operations_old (
			branch_id TEXT NOT NULL REFERENCES branches (id),
			operation_id TEXT NOT NULL CHECK (length(trim(operation_id)) > 0),
			request_payload TEXT NOT NULL,
			event_id TEXT NOT NULL REFERENCES events (id),
			result TEXT,
			created_at TEXT NOT NULL,
			PRIMARY KEY (branch_id, operation_id)
		)`,
		`INSERT INTO append_operations_old (
			branch_id, operation_id, request_payload, event_id, result, created_at
		)
		SELECT
			branch_id, operation_id, request_payload, event_id, result, created_at
		FROM append_operations`,
		`DROP TABLE append_operations`,
		`ALTER TABLE append_operations_old RENAME TO append_operations`,
		`CREATE TABLE books_old (
			id TEXT PRIMARY KEY CHECK (length(id) = 36),
			title TEXT NOT NULL CHECK (length(trim(title)) > 0),
			description TEXT NOT NULL DEFAULT '',
			created_at TEXT NOT NULL,
			updated_at TEXT NOT NULL,
			baseline_branch_id TEXT NOT NULL CHECK (length(baseline_branch_id) = 36),
			latest_append_branch_id TEXT CHECK (latest_append_branch_id IS NULL OR length(latest_append_branch_id) = 36),
			latest_append_event_id TEXT CHECK (latest_append_event_id IS NULL OR length(latest_append_event_id) = 36),
			revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
			visibility TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'public')),
			change_version INTEGER NOT NULL DEFAULT 1 CHECK (change_version > 0),
			CHECK (
				(latest_append_branch_id IS NULL AND latest_append_event_id IS NULL)
				OR (latest_append_branch_id IS NOT NULL AND latest_append_event_id IS NOT NULL)
			),
			FOREIGN KEY (baseline_branch_id, id)
				REFERENCES branches (id, book_id)
				DEFERRABLE INITIALLY DEFERRED,
			FOREIGN KEY (latest_append_branch_id, id)
				REFERENCES branches (id, book_id)
				DEFERRABLE INITIALLY DEFERRED,
			FOREIGN KEY (latest_append_event_id)
				REFERENCES events (id)
				DEFERRABLE INITIALLY DEFERRED
		)`,
		`INSERT INTO books_old (
			id, title, description, created_at, updated_at, baseline_branch_id,
			latest_append_branch_id, latest_append_event_id, revision, visibility, change_version
		)
		SELECT
			id, title, description, created_at, updated_at, baseline_branch_id,
			latest_append_branch_id, latest_append_event_id, revision, visibility, change_version
		FROM books`,
		`DROP TABLE books`,
		`ALTER TABLE books_old RENAME TO books`,
		`DROP INDEX IF EXISTS events_branch_id_id_key`,
	})
}
