package postgres

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"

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

func (r *repo) attachEventSources(ctx context.Context, events []app.Event) error {
	if len(events) == 0 {
		return nil
	}
	eventIDs := make([]string, len(events))
	indexByID := make(map[string]int, len(events))
	for i := range events {
		events[i].Sources = make([]app.Source, 0)
		eventIDs[i] = events[i].ID
		indexByID[events[i].ID] = i
	}
	rows, err := r.tx.QueryContext(ctx, `
		SELECT event_id, label, url
		FROM event_sources
		WHERE event_id = ANY($1::text[]::uuid[])
		ORDER BY event_id, position
	`, eventIDs)
	if err != nil {
		return fmt.Errorf("read event sources: %w", err)
	}
	defer rows.Close()

	for rows.Next() {
		var eventID, label string
		var urlVal sql.NullString
		if err := rows.Scan(&eventID, &label, &urlVal); err != nil {
			return fmt.Errorf("scan event source: %w", err)
		}
		if idx, ok := indexByID[eventID]; ok {
			events[idx].Sources = append(events[idx].Sources, app.Source{
				Label: label,
				URL:   urlVal.String,
			})
		}
	}
	if err := rows.Err(); err != nil {
		return fmt.Errorf("read event sources: %w", err)
	}
	return nil
}

func (r *repo) BookExists(ctx context.Context, bookID string) (bool, error) {
	var exists bool
	if err := r.tx.QueryRowContext(ctx, `
		SELECT EXISTS (SELECT 1 FROM books WHERE id = $1)
	`, bookID).Scan(&exists); err != nil {
		return false, fmt.Errorf("check book: %w", err)
	}
	return exists, nil
}

func (r *repo) GetBook(ctx context.Context, bookID string) (app.Book, error) {
	book, err := scanBookRow(r.tx.QueryRowContext(ctx, bookSelect+`
		WHERE book.id = $1
	`, bookID))
	if errors.Is(err, sql.ErrNoRows) {
		return app.Book{}, app.ErrNotFound
	}
	if err != nil {
		return app.Book{}, fmt.Errorf("get book: %w", err)
	}
	return book, nil
}

func (r *repo) ListBooks(ctx context.Context, publicOnly bool) ([]app.Book, error) {
	query := bookSelect
	if publicOnly {
		query += ` WHERE book.visibility = 'public'`
	}
	query += ` ORDER BY book.updated_at DESC, book.id`
	rows, err := r.tx.QueryContext(ctx, query)
	if err != nil {
		return nil, fmt.Errorf("list books: %w", err)
	}
	defer rows.Close()

	books := make([]app.Book, 0)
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

func (r *repo) GetBranch(ctx context.Context, bookID, branchID string) (app.Branch, error) {
	branch, err := scanBranchRow(r.tx.QueryRowContext(ctx, `
		SELECT id, book_id, name, head_event_id, baseline, parent_branch_id, fork_event_id, hypothesis
		FROM branches
		WHERE id = $1 AND book_id = $2
	`, branchID, bookID))
	if errors.Is(err, sql.ErrNoRows) {
		return app.Branch{}, app.ErrNotFound
	}
	if err != nil {
		return app.Branch{}, fmt.Errorf("get branch: %w", err)
	}
	return branch, nil
}

func (r *repo) ListBranches(ctx context.Context, bookID string) ([]app.Branch, error) {
	rows, err := r.tx.QueryContext(ctx, `
		SELECT id, book_id, name, head_event_id, baseline, parent_branch_id, fork_event_id, hypothesis
		FROM branches
		WHERE book_id = $1
	`, bookID)
	if err != nil {
		return nil, fmt.Errorf("list branches: %w", err)
	}
	defer rows.Close()

	branches := make([]app.Branch, 0)
	for rows.Next() {
		branch, err := scanBranchRow(rows)
		if err != nil {
			return nil, fmt.Errorf("read branch: %w", err)
		}
		branches = append(branches, branch)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("read branches: %w", err)
	}
	storeutil.SortBranches(branches)
	return branches, nil
}

func (r *repo) LoadLineage(ctx context.Context, branchID string) ([]app.Branch, error) {
	rows, err := r.tx.QueryContext(ctx, `
		WITH RECURSIVE lineage AS (
			SELECT id, book_id, name, head_event_id, baseline, parent_branch_id, fork_event_id, hypothesis, 0 AS depth
			FROM branches
			WHERE id = $1

			UNION ALL

			SELECT parent.id, parent.book_id, parent.name, parent.head_event_id, parent.baseline,
				parent.parent_branch_id, parent.fork_event_id, parent.hypothesis, lineage.depth + 1
			FROM branches AS parent
			JOIN lineage ON parent.id = lineage.parent_branch_id
		)
		SELECT id, book_id, name, head_event_id, baseline, parent_branch_id, fork_event_id, hypothesis
		FROM lineage
		ORDER BY depth DESC
	`, branchID)
	if err != nil {
		return nil, fmt.Errorf("read branch lineage: %w", err)
	}
	defer rows.Close()

	lineage := make([]app.Branch, 0)
	for rows.Next() {
		branch, err := scanBranchRow(rows)
		if err != nil {
			return nil, fmt.Errorf("read lineage branch: %w", err)
		}
		lineage = append(lineage, branch)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("read branch lineage: %w", err)
	}
	return lineage, nil
}

const eventHistoryCTE = `
	WITH RECURSIVE history AS (
		SELECT id, branch_id, predecessor_id, title, body, display_time, event_kind, 0 AS distance
		FROM events
		WHERE id = $1

		UNION ALL

		SELECT event.id, event.branch_id, event.predecessor_id, event.title, event.body,
			event.display_time, event.event_kind, history.distance + 1
		FROM events AS event
		JOIN history ON event.id = history.predecessor_id
	)
`

func (r *repo) LoadVisibleEvents(ctx context.Context, headEventID string) ([]app.Event, error) {
	rows, err := r.tx.QueryContext(ctx, eventHistoryCTE+`
		SELECT
			history.id,
			history.branch_id,
			history.predecessor_id,
			history.title,
			history.body,
			history.display_time,
			history.event_kind
		FROM history
		ORDER BY history.distance DESC
	`, headEventID)
	if err != nil {
		return nil, fmt.Errorf("read visible events: %w", err)
	}
	defer rows.Close()

	events := make([]app.Event, 0)
	for rows.Next() {
		event, err := storeutil.ScanEventBase(rows)
		if err != nil {
			return nil, fmt.Errorf("read event: %w", err)
		}
		events = append(events, event)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("read visible events: %w", err)
	}
	if err := r.attachEventSources(ctx, events); err != nil {
		return nil, err
	}
	return events, nil
}

func (r *repo) LoadVisibleEventIDs(ctx context.Context, headEventID string) (map[string]struct{}, error) {
	rows, err := r.tx.QueryContext(ctx, `
		WITH RECURSIVE visible AS (
			SELECT id, predecessor_id FROM events WHERE id = $1
			UNION ALL
			SELECT event.id, event.predecessor_id
			FROM events AS event
			JOIN visible ON event.id = visible.predecessor_id
		)
		SELECT id FROM visible
	`, headEventID)
	if err != nil {
		return nil, fmt.Errorf("read visible event IDs: %w", err)
	}
	defer rows.Close()

	visible := make(map[string]struct{})
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, fmt.Errorf("scan visible event ID: %w", err)
		}
		visible[id] = struct{}{}
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("read visible event IDs: %w", err)
	}
	return visible, nil
}

func (r *repo) LoadVisibleEventOrder(ctx context.Context, headEventID string) ([]string, error) {
	rows, err := r.tx.QueryContext(ctx, `
		WITH RECURSIVE visible AS (
			SELECT id, predecessor_id, 0 AS distance FROM events WHERE id = $1
			UNION ALL
			SELECT event.id, event.predecessor_id, visible.distance + 1
			FROM events AS event
			JOIN visible ON event.id = visible.predecessor_id
		)
		SELECT id FROM visible ORDER BY distance DESC
	`, headEventID)
	if err != nil {
		return nil, fmt.Errorf("read visible event order: %w", err)
	}
	defer rows.Close()

	ordered := make([]string, 0)
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, fmt.Errorf("scan visible event order: %w", err)
		}
		ordered = append(ordered, id)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("read visible event order: %w", err)
	}
	return ordered, nil
}

func (r *repo) LoadEventsByIDs(ctx context.Context, eventIDs []string) ([]app.Event, error) {
	if len(eventIDs) == 0 {
		return make([]app.Event, 0), nil
	}
	rows, err := r.tx.QueryContext(ctx, `
		SELECT id, branch_id, predecessor_id, title, body, display_time, event_kind
		FROM events
		WHERE id = ANY($1::text[]::uuid[])
	`, eventIDs)
	if err != nil {
		return nil, fmt.Errorf("read events by ids: %w", err)
	}
	defer rows.Close()

	events := make([]app.Event, 0, len(eventIDs))
	for rows.Next() {
		event, err := storeutil.ScanEventBase(rows)
		if err != nil {
			return nil, fmt.Errorf("scan event by id: %w", err)
		}
		events = append(events, event)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("read events by ids: %w", err)
	}
	if err := r.attachEventSources(ctx, events); err != nil {
		return nil, err
	}
	return events, nil
}

func (r *repo) LoadBookEvents(ctx context.Context, bookID string) ([]app.Event, error) {
	rows, err := r.tx.QueryContext(ctx, `
		SELECT event.id, event.branch_id, event.predecessor_id,
			event.title, event.body, event.display_time, event.event_kind
		FROM events AS event
		JOIN branches AS branch ON branch.id = event.branch_id
		WHERE branch.book_id = $1
		ORDER BY event.id
	`, bookID)
	if err != nil {
		return nil, fmt.Errorf("read book events: %w", err)
	}
	defer rows.Close()

	events := make([]app.Event, 0)
	for rows.Next() {
		event, err := storeutil.ScanEventBase(rows)
		if err != nil {
			return nil, fmt.Errorf("scan book event: %w", err)
		}
		events = append(events, event)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("read book events: %w", err)
	}
	if err := r.attachEventSources(ctx, events); err != nil {
		return nil, err
	}
	return events, nil
}

func (r *repo) LoadCausalEdgesForEvents(ctx context.Context, eventIDs []string) ([]app.CausalEdge, error) {
	if len(eventIDs) == 0 {
		return make([]app.CausalEdge, 0), nil
	}
	rows, err := r.tx.QueryContext(ctx, `
		SELECT source_event_id, target_event_id, explanation
		FROM causal_edges
		WHERE source_event_id = ANY($1::text[]::uuid[])
		  AND target_event_id = ANY($1::text[]::uuid[])
		ORDER BY source_event_id, target_event_id
	`, eventIDs)
	if err != nil {
		return nil, fmt.Errorf("read causal edges: %w", err)
	}
	defer rows.Close()

	edges := make([]app.CausalEdge, 0)
	for rows.Next() {
		edge, err := storeutil.ScanCausalEdge(rows)
		if err != nil {
			return nil, fmt.Errorf("scan causal edge: %w", err)
		}
		edges = append(edges, edge)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("read causal edges: %w", err)
	}
	return edges, nil
}

func (r *repo) LoadCausalEdgesByTargets(ctx context.Context, targetEventIDs []string) ([]app.CausalEdge, error) {
	if len(targetEventIDs) == 0 {
		return make([]app.CausalEdge, 0), nil
	}
	rows, err := r.tx.QueryContext(ctx, `
		SELECT source_event_id, target_event_id, explanation
		FROM causal_edges
		WHERE target_event_id = ANY($1::text[]::uuid[])
		ORDER BY source_event_id, target_event_id
	`, targetEventIDs)
	if err != nil {
		return nil, fmt.Errorf("read causal edges by targets: %w", err)
	}
	defer rows.Close()

	edges := make([]app.CausalEdge, 0)
	for rows.Next() {
		edge, err := storeutil.ScanCausalEdge(rows)
		if err != nil {
			return nil, fmt.Errorf("scan causal edge: %w", err)
		}
		edges = append(edges, edge)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("read causal edges by targets: %w", err)
	}
	return edges, nil
}

func (r *repo) LoadBookCausalEdges(ctx context.Context, bookID string) ([]app.CausalEdge, error) {
	rows, err := r.tx.QueryContext(ctx, `
		SELECT edge.source_event_id, edge.target_event_id, edge.explanation
		FROM causal_edges AS edge
		JOIN events AS source_event ON source_event.id = edge.source_event_id
		JOIN branches AS source_branch ON source_branch.id = source_event.branch_id
		WHERE source_branch.book_id = $1
		ORDER BY edge.source_event_id, edge.target_event_id
	`, bookID)
	if err != nil {
		return nil, fmt.Errorf("read book causal edges: %w", err)
	}
	defer rows.Close()

	edges := make([]app.CausalEdge, 0)
	for rows.Next() {
		var edge app.CausalEdge
		if err := rows.Scan(&edge.SourceEventID, &edge.TargetEventID, &edge.Explanation); err != nil {
			return nil, fmt.Errorf("scan book causal edge: %w", err)
		}
		edges = append(edges, edge)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("read book causal edges: %w", err)
	}
	return edges, nil
}

func (r *repo) LockBook(ctx context.Context, bookID string) (app.BookVersions, error) {
	var versions app.BookVersions
	err := r.tx.QueryRowContext(ctx, "SELECT revision, change_version FROM books WHERE id = $1 FOR UPDATE", bookID).Scan(&versions.Revision, &versions.ChangeVersion)
	if errors.Is(err, sql.ErrNoRows) {
		return app.BookVersions{}, app.ErrNotFound
	}
	if err != nil {
		return app.BookVersions{}, fmt.Errorf("lock book: %w", err)
	}
	return versions, nil
}

func (r *repo) LockBranch(ctx context.Context, bookID, branchID string) (app.Branch, error) {
	branch, err := scanBranchRow(r.tx.QueryRowContext(ctx, `
		SELECT id, book_id, name, head_event_id, baseline, parent_branch_id, fork_event_id, hypothesis
		FROM branches
		WHERE id = $1 AND book_id = $2
		FOR UPDATE
	`, branchID, bookID))
	if errors.Is(err, sql.ErrNoRows) {
		return app.Branch{}, app.ErrNotFound
	}
	if err != nil {
		return app.Branch{}, fmt.Errorf("lock branch: %w", err)
	}
	return branch, nil
}

func (r *repo) CreateBookAndBaseline(
	ctx context.Context,
	book app.Book,
	baseline app.Branch,
	now time.Time,
) (app.Book, error) {
	changeVersion := book.ChangeVersion
	if changeVersion < 1 {
		changeVersion = 1
	}
	var created app.Book
	err := r.tx.QueryRowContext(ctx, `
		INSERT INTO books (id, title, description, visibility, baseline_branch_id, updated_at, revision, change_version)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
		RETURNING id, title, description, visibility, updated_at, baseline_branch_id, revision, change_version
	`, book.ID, book.Title, book.Description, book.Visibility, book.BaselineBranchID, now, book.Revision, changeVersion).Scan(
		&created.ID,
		&created.Title,
		&created.Description,
		&created.Visibility,
		&created.UpdatedAt,
		&created.BaselineBranchID,
		&created.Revision,
		&created.ChangeVersion,
	)
	if err != nil {
		return app.Book{}, fmt.Errorf("insert book: %w", err)
	}

	if _, err := r.tx.ExecContext(ctx, `
		INSERT INTO branches (id, book_id, name, baseline)
		VALUES ($1, $2, $3, true)
	`, baseline.ID, baseline.BookID, baseline.Name); err != nil {
		return app.Book{}, fmt.Errorf("insert baseline branch: %w", err)
	}
	return created, nil
}

func (r *repo) InsertFork(ctx context.Context, branch app.Branch, now time.Time) (app.Branch, error) {
	created, err := scanBranchRow(r.tx.QueryRowContext(ctx, `
		INSERT INTO branches (
			id, book_id, name, head_event_id, baseline, parent_branch_id, fork_event_id, hypothesis
		)
		VALUES ($1, $2, $3, $4, false, $5, $6, $7)
		RETURNING id, book_id, name, head_event_id, baseline, parent_branch_id, fork_event_id, hypothesis
	`, branch.ID, branch.BookID, branch.Name, branch.HeadEventID, branch.ParentBranchID, branch.ForkEventID, branch.Hypothesis))
	if err != nil {
		return app.Branch{}, fmt.Errorf("insert fork branch: %w", err)
	}
	if _, err := r.tx.ExecContext(ctx, `
		UPDATE books
		SET updated_at = GREATEST(updated_at, $2), change_version = change_version + 1
		WHERE id = $1
	`, branch.BookID, now); err != nil {
		return app.Branch{}, fmt.Errorf("touch book: %w", err)
	}
	return created, nil
}

func (r *repo) LookupAppendOperation(
	ctx context.Context,
	branchID, operationID string,
	canonicalPayload []byte,
) (bool, bool, []byte, bool, error) {
	var payloadMatches bool
	var storedResult sql.NullString
	err := r.tx.QueryRowContext(ctx, `
		SELECT request_payload = $3::jsonb, result::text
		FROM append_operations
		WHERE branch_id = $1 AND operation_id = $2
	`, branchID, operationID, string(canonicalPayload)).Scan(&payloadMatches, &storedResult)
	if errors.Is(err, sql.ErrNoRows) {
		return false, false, nil, false, nil
	}
	if err != nil {
		return false, false, nil, false, fmt.Errorf("read append operation: %w", err)
	}
	if storedResult.Valid {
		return true, payloadMatches, []byte(storedResult.String), true, nil
	}
	return true, payloadMatches, nil, false, nil
}

func (r *repo) InsertEvent(ctx context.Context, event app.Event, createdAt time.Time) error {
	var predecessorID any
	if event.PredecessorID != nil {
		predecessorID = *event.PredecessorID
	}
	if _, err := r.tx.ExecContext(ctx, `
		INSERT INTO events (id, branch_id, predecessor_id, title, body, display_time, event_kind, created_at)
		VALUES ($1, $2, $3, $4, $5, NULLIF($6, ''), $7, $8)
	`, event.ID, event.BranchID, predecessorID, event.Title, event.Body, event.DisplayTime, event.Kind, createdAt); err != nil {
		return fmt.Errorf("insert event: %w", err)
	}
	for position, source := range event.Sources {
		if _, err := r.tx.ExecContext(ctx, `
			INSERT INTO event_sources (event_id, position, label, url)
			VALUES ($1, $2, $3, NULLIF($4, ''))
		`, event.ID, position, source.Label, source.URL); err != nil {
			return fmt.Errorf("insert event source: %w", err)
		}
	}
	return nil
}

func (r *repo) InsertCausalEdge(ctx context.Context, edge app.CausalEdge) error {
	if _, err := r.tx.ExecContext(ctx, `
		INSERT INTO causal_edges (source_event_id, target_event_id, explanation)
		VALUES ($1, $2, $3)
	`, edge.SourceEventID, edge.TargetEventID, edge.Explanation); err != nil {
		return fmt.Errorf("insert causal edge: %w", err)
	}
	return nil
}

func (r *repo) UpdateBranchHead(ctx context.Context, bookID, branchID, headEventID string, now time.Time) error {
	if _, err := r.tx.ExecContext(ctx, `
		UPDATE branches SET head_event_id = $1 WHERE id = $2
	`, headEventID, branchID); err != nil {
		return fmt.Errorf("advance branch: %w", err)
	}
	if _, err := r.tx.ExecContext(ctx, `
		UPDATE books
		SET
			updated_at = GREATEST(updated_at, $4),
			latest_append_branch_id = $2,
			latest_append_event_id = $3,
			change_version = change_version + 1
		WHERE id = $1
	`, bookID, branchID, headEventID, now); err != nil {
		return fmt.Errorf("touch book: %w", err)
	}
	return nil
}

func (r *repo) RecordAppendOperation(
	ctx context.Context,
	branchID, operationID string,
	canonicalPayload []byte,
	eventID string,
	resultJSON []byte,
	createdAt time.Time,
) error {
	if _, err := r.tx.ExecContext(ctx, `
		INSERT INTO append_operations (branch_id, operation_id, request_payload, event_id, result, created_at)
		VALUES ($1, $2, $3::jsonb, $4, $5::jsonb, $6)
	`, branchID, operationID, string(canonicalPayload), eventID, string(resultJSON), createdAt); err != nil {
		return fmt.Errorf("record append operation: %w", err)
	}
	return nil
}

func (r *repo) UpdateBook(ctx context.Context, bookID, title, description, visibility string, now time.Time) (int64, error) {
	var revision int64
	err := r.tx.QueryRowContext(ctx, `
		UPDATE books
		SET
			title = $2,
			description = $3,
			visibility = COALESCE(NULLIF($4, ''), visibility),
			revision = revision + 1,
			change_version = change_version + 1,
			updated_at = GREATEST(updated_at, $5)
		WHERE id = $1
		RETURNING revision
	`, bookID, title, description, visibility, now).Scan(&revision)
	if err != nil {
		return 0, fmt.Errorf("update book: %w", err)
	}
	return revision, nil
}

func (r *repo) UpdateBranch(ctx context.Context, bookID, branchID, name, hypothesis string) (app.Branch, error) {
	branch, err := scanBranchRow(r.tx.QueryRowContext(ctx, `
		UPDATE branches
		SET name = $3, hypothesis = $4
		WHERE book_id = $1 AND id = $2
		RETURNING id, book_id, name, head_event_id, baseline, parent_branch_id, fork_event_id, hypothesis
	`, bookID, branchID, name, hypothesis))
	if err != nil {
		return app.Branch{}, fmt.Errorf("update branch: %w", err)
	}
	return branch, nil
}

func (r *repo) BumpBookRevision(ctx context.Context, bookID string, now time.Time) (int64, error) {
	var revision int64
	err := r.tx.QueryRowContext(ctx, `
		UPDATE books
		SET revision = revision + 1, change_version = change_version + 1, updated_at = GREATEST(updated_at, $2)
		WHERE id = $1
		RETURNING revision
	`, bookID, now).Scan(&revision)
	if err != nil {
		return 0, fmt.Errorf("bump book revision: %w", err)
	}
	return revision, nil
}

func (r *repo) UpdateEvent(ctx context.Context, bookID, eventID string, input app.EventInput) error {
	res, err := r.tx.ExecContext(ctx, `
		UPDATE events
		SET title = $3, body = $4, display_time = NULLIF($5, '')
		WHERE id = $1 AND branch_id IN (SELECT id FROM branches WHERE book_id = $2)
	`, eventID, bookID, input.Title, input.Body, input.DisplayTime)
	if err != nil {
		return fmt.Errorf("update event: %w", err)
	}
	affected, err := res.RowsAffected()
	if err != nil {
		return fmt.Errorf("update event rows affected: %w", err)
	}
	if affected == 0 {
		return app.ErrNotFound
	}
	if _, err := r.tx.ExecContext(ctx, `
		DELETE FROM event_sources WHERE event_id = $1
	`, eventID); err != nil {
		return fmt.Errorf("replace event sources: %w", err)
	}
	for position, source := range input.Sources {
		if _, err := r.tx.ExecContext(ctx, `
			INSERT INTO event_sources (event_id, position, label, url)
			VALUES ($1, $2, $3, NULLIF($4, ''))
		`, eventID, position, source.Label, source.URL); err != nil {
			return fmt.Errorf("insert event source: %w", err)
		}
	}
	return nil
}

func (r *repo) ListImpactedBranches(ctx context.Context, bookID, eventID string) ([]app.Branch, error) {
	rows, err := r.tx.QueryContext(ctx, `
		WITH RECURSIVE descendants AS (
			SELECT id
			FROM events
			WHERE id = $2

			UNION ALL

			SELECT event.id
			FROM events AS event
			JOIN descendants ON event.predecessor_id = descendants.id
		)
		SELECT
			branch.id, branch.book_id, branch.name, branch.head_event_id,
			branch.baseline, branch.parent_branch_id, branch.fork_event_id, branch.hypothesis
		FROM branches AS branch
		WHERE branch.book_id = $1
		  AND branch.head_event_id IN (SELECT id FROM descendants)
	`, bookID, eventID)
	if err != nil {
		return nil, fmt.Errorf("read affected branches: %w", err)
	}
	defer rows.Close()

	branches := make([]app.Branch, 0)
	for rows.Next() {
		branch, err := scanBranchRow(rows)
		if err != nil {
			return nil, fmt.Errorf("read affected branch: %w", err)
		}
		branches = append(branches, branch)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("read affected branches: %w", err)
	}
	storeutil.SortBranches(branches)
	return branches, nil
}

func (r *repo) HasDependentBranches(ctx context.Context, bookID, branchID string) (bool, error) {
	var hasDependents bool
	if err := r.tx.QueryRowContext(ctx, `
		SELECT EXISTS (
			SELECT 1
			FROM branches AS dependent
			WHERE dependent.book_id = $1
			  AND dependent.id <> $2
			  AND (
				dependent.parent_branch_id = $2
				OR dependent.head_event_id IN (SELECT id FROM events WHERE branch_id = $2)
				OR dependent.fork_event_id IN (SELECT id FROM events WHERE branch_id = $2)
			  )
		)
	`, bookID, branchID).Scan(&hasDependents); err != nil {
		return false, fmt.Errorf("check branch dependents: %w", err)
	}
	return hasDependents, nil
}

func (r *repo) DeleteBranch(ctx context.Context, bookID, branchID string, now time.Time) (int64, error) {
	var revision int64
	err := r.tx.QueryRowContext(ctx, `
		UPDATE books
		SET
			revision = revision + 1,
			change_version = change_version + 1,
			updated_at = GREATEST(updated_at, $3),
			latest_append_branch_id = CASE WHEN latest_append_branch_id = $2 THEN NULL ELSE latest_append_branch_id END,
			latest_append_event_id = CASE WHEN latest_append_branch_id = $2 THEN NULL ELSE latest_append_event_id END
		WHERE id = $1
		RETURNING revision
	`, bookID, branchID, now).Scan(&revision)
	if err != nil {
		return 0, fmt.Errorf("prepare branch deletion: %w", err)
	}
	if _, err := r.tx.ExecContext(ctx, `
		DELETE FROM causal_edges
		WHERE source_event_id IN (SELECT id FROM events WHERE branch_id = $1)
		   OR target_event_id IN (SELECT id FROM events WHERE branch_id = $1)
	`, branchID); err != nil {
		return 0, fmt.Errorf("delete branch causal edges: %w", err)
	}
	if _, err := r.tx.ExecContext(ctx, `DELETE FROM append_operations WHERE branch_id = $1`, branchID); err != nil {
		return 0, fmt.Errorf("delete branch append operations: %w", err)
	}
	if _, err := r.tx.ExecContext(ctx, `UPDATE branches SET head_event_id = NULL WHERE id = $1`, branchID); err != nil {
		return 0, fmt.Errorf("detach branch head: %w", err)
	}
	if _, err := r.tx.ExecContext(ctx, `DELETE FROM events WHERE branch_id = $1`, branchID); err != nil {
		return 0, fmt.Errorf("delete branch events: %w", err)
	}
	if _, err := r.tx.ExecContext(ctx, `DELETE FROM branches WHERE book_id = $1 AND id = $2`, bookID, branchID); err != nil {
		return 0, fmt.Errorf("delete branch: %w", err)
	}
	return revision, nil
}

func (r *repo) DeleteBook(ctx context.Context, bookID string) error {
	if _, err := r.tx.ExecContext(ctx, `
		DELETE FROM append_operations
		WHERE branch_id IN (SELECT id FROM branches WHERE book_id = $1)
	`, bookID); err != nil {
		return fmt.Errorf("delete book append operations: %w", err)
	}
	if _, err := r.tx.ExecContext(ctx, `
		DELETE FROM causal_edges
		WHERE source_event_id IN (
			SELECT event.id FROM events AS event JOIN branches AS branch ON branch.id = event.branch_id WHERE branch.book_id = $1
		)
		OR target_event_id IN (
			SELECT event.id FROM events AS event JOIN branches AS branch ON branch.id = event.branch_id WHERE branch.book_id = $1
		)
	`, bookID); err != nil {
		return fmt.Errorf("delete book causal edges: %w", err)
	}
	if _, err := r.tx.ExecContext(ctx, `
		UPDATE books SET latest_append_branch_id = NULL, latest_append_event_id = NULL WHERE id = $1
	`, bookID); err != nil {
		return fmt.Errorf("clear book latest append: %w", err)
	}
	// Preserve parent_branch_id and fork_event_id on non-baseline branches so their CHECK constraints stay valid until deletion.
	if _, err := r.tx.ExecContext(ctx, `
		UPDATE branches SET head_event_id = NULL WHERE book_id = $1
	`, bookID); err != nil {
		return fmt.Errorf("detach book branches: %w", err)
	}
	if _, err := r.tx.ExecContext(ctx, `
		DELETE FROM events WHERE branch_id IN (SELECT id FROM branches WHERE book_id = $1)
	`, bookID); err != nil {
		return fmt.Errorf("delete book events: %w", err)
	}
	if _, err := r.tx.ExecContext(ctx, `DELETE FROM branches WHERE book_id = $1`, bookID); err != nil {
		return fmt.Errorf("delete book branches: %w", err)
	}
	if _, err := r.tx.ExecContext(ctx, `DELETE FROM books WHERE id = $1`, bookID); err != nil {
		return fmt.Errorf("delete book: %w", err)
	}
	return nil
}

func (r *repo) ImportBook(
	ctx context.Context,
	book app.Book,
	branches []app.Branch,
	events []app.Event,
	edges []app.CausalEdge,
) (app.Book, error) {
	changeVersion := book.ChangeVersion
	if changeVersion < 1 {
		changeVersion = 1
	}
	if _, err := r.tx.ExecContext(ctx, `
		INSERT INTO books (id, title, description, visibility, baseline_branch_id, updated_at, revision, change_version)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
	`, book.ID, book.Title, book.Description, book.Visibility, book.BaselineBranchID, book.UpdatedAt, book.Revision, changeVersion); err != nil {
		return app.Book{}, fmt.Errorf("insert imported book: %w", err)
	}
	branchStmt, err := r.tx.PrepareContext(ctx, `
		INSERT INTO branches (id, book_id, name, head_event_id, baseline, parent_branch_id, fork_event_id, hypothesis)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
	`)
	if err != nil {
		return app.Book{}, fmt.Errorf("prepare imported branch insert: %w", err)
	}
	defer branchStmt.Close()
	for _, branch := range branches {
		if _, err := branchStmt.ExecContext(ctx,
			branch.ID, branch.BookID, branch.Name, branch.HeadEventID, branch.Baseline, branch.ParentBranchID, branch.ForkEventID, branch.Hypothesis,
		); err != nil {
			return app.Book{}, fmt.Errorf("insert imported branch %q: %w", branch.Name, err)
		}
	}
	eventStmt, err := r.tx.PrepareContext(ctx, `
		INSERT INTO events (id, branch_id, predecessor_id, title, body, display_time, event_kind, created_at)
		VALUES ($1, $2, $3, $4, $5, NULLIF($6, ''), $7, $8)
	`)
	if err != nil {
		return app.Book{}, fmt.Errorf("prepare imported event insert: %w", err)
	}
	defer eventStmt.Close()
	sourceStmt, err := r.tx.PrepareContext(ctx, `
		INSERT INTO event_sources (event_id, position, label, url)
		VALUES ($1, $2, $3, NULLIF($4, ''))
	`)
	if err != nil {
		return app.Book{}, fmt.Errorf("prepare imported source insert: %w", err)
	}
	defer sourceStmt.Close()
	for _, event := range events {
		if _, err := eventStmt.ExecContext(ctx,
			event.ID, event.BranchID, event.PredecessorID, event.Title, event.Body, event.DisplayTime, event.Kind, book.UpdatedAt,
		); err != nil {
			return app.Book{}, fmt.Errorf("insert event: %w", err)
		}
		for position, source := range event.Sources {
			if _, err := sourceStmt.ExecContext(ctx, event.ID, position, source.Label, source.URL); err != nil {
				return app.Book{}, fmt.Errorf("insert event source: %w", err)
			}
		}
	}
	edgeStmt, err := r.tx.PrepareContext(ctx, `
		INSERT INTO causal_edges (source_event_id, target_event_id, explanation)
		VALUES ($1, $2, $3)
	`)
	if err != nil {
		return app.Book{}, fmt.Errorf("prepare imported causal edge insert: %w", err)
	}
	defer edgeStmt.Close()
	for _, edge := range edges {
		if _, err := edgeStmt.ExecContext(ctx, edge.SourceEventID, edge.TargetEventID, edge.Explanation); err != nil {
			return app.Book{}, fmt.Errorf("insert causal edge: %w", err)
		}
	}
	return r.GetBook(ctx, book.ID)
}
