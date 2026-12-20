package sqlite

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"strings"
	"time"

	"github.com/xswt442-cmd/regyre/internal/app"
	"github.com/xswt442-cmd/regyre/internal/store/storeutil"
)

const sqliteTimeFormat = "2006-01-02T15:04:05.000000Z"

type Store struct {
	db        *sql.DB
	writeLock chan struct{}
}

func NewStore(db *sql.DB) *Store {
	return &Store{
		db:        db,
		writeLock: make(chan struct{}, 1),
	}
}

func (s *Store) Ping(ctx context.Context) error {
	return s.db.PingContext(ctx)
}

func (s *Store) ReadTx(ctx context.Context, fn func(app.ReadRepo) error) error {
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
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
	if err := ctx.Err(); err != nil {
		return err
	}
	select {
	case s.writeLock <- struct{}{}:
		defer func() { <-s.writeLock }()
	case <-ctx.Done():
		return ctx.Err()
	}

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

func formatTime(t time.Time) string {
	return t.UTC().Format(sqliteTimeFormat)
}

func parseTime(raw string) (time.Time, error) {
	parsed, err := time.Parse(sqliteTimeFormat, raw)
	if err != nil {
		return time.Parse(time.RFC3339Nano, raw)
	}
	return parsed, nil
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
	var updatedRaw string
	var latestBranchID, latestEventID, latestBranchName, latestEventTitle sql.NullString
	if err := scanner.Scan(
		&book.ID,
		&book.Title,
		&book.Description,
		&book.Visibility,
		&updatedRaw,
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
	updatedAt, err := parseTime(updatedRaw)
	if err != nil {
		return app.Book{}, fmt.Errorf("parse book updated_at %q: %w", updatedRaw, err)
	}
	book.UpdatedAt = updatedAt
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
	var baselineInt int
	var headEventID, parentBranchID, forkEventID sql.NullString
	if err := scanner.Scan(
		&branch.ID,
		&branch.BookID,
		&branch.Name,
		&headEventID,
		&baselineInt,
		&parentBranchID,
		&forkEventID,
		&branch.Hypothesis,
	); err != nil {
		return app.Branch{}, err
	}
	branch.Baseline = baselineInt != 0
	branch.HeadEventID = storeutil.NullableString(headEventID)
	branch.ParentBranchID = storeutil.NullableString(parentBranchID)
	branch.ForkEventID = storeutil.NullableString(forkEventID)
	return branch, nil
}

func (r *repo) attachEventSources(ctx context.Context, events []app.Event) error {
	if len(events) == 0 {
		return nil
	}
	indexByID := make(map[string]int, len(events))
	for i := range events {
		events[i].Sources = make([]app.Source, 0)
		indexByID[events[i].ID] = i
	}

	const chunkSize = 400
	for start := 0; start < len(events); start += chunkSize {
		end := start + chunkSize
		if end > len(events) {
			end = len(events)
		}
		args := make([]any, 0, end-start)
		placeholders := make([]string, 0, end-start)
		for _, event := range events[start:end] {
			args = append(args, event.ID)
			placeholders = append(placeholders, "?")
		}
		rows, err := r.tx.QueryContext(ctx, fmt.Sprintf(`
			SELECT event_id, label, url
			FROM event_sources
			WHERE event_id IN (%s)
			ORDER BY event_id, position
		`, strings.Join(placeholders, ",")), args...)
		if err != nil {
			return fmt.Errorf("read event sources: %w", err)
		}
		for rows.Next() {
			var eventID, label string
			var urlVal sql.NullString
			if err := rows.Scan(&eventID, &label, &urlVal); err != nil {
				rows.Close()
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
			rows.Close()
			return fmt.Errorf("read event sources: %w", err)
		}
		rows.Close()
	}
	return nil
}

func (r *repo) BookExists(ctx context.Context, bookID string) (bool, error) {
	var exists bool
	if err := r.tx.QueryRowContext(ctx, `
		SELECT EXISTS (SELECT 1 FROM books WHERE id = ?)
	`, bookID).Scan(&exists); err != nil {
		return false, fmt.Errorf("check book: %w", err)
	}
	return exists, nil
}

func (r *repo) GetBook(ctx context.Context, bookID string) (app.Book, error) {
	book, err := scanBookRow(r.tx.QueryRowContext(ctx, bookSelect+`
		WHERE book.id = ?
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
		WHERE id = ? AND book_id = ?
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
		WHERE book_id = ?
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
			WHERE id = ?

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

func (r *repo) LoadVisibleEvents(ctx context.Context, headEventID string) ([]app.Event, error) {
	rows, err := r.tx.QueryContext(ctx, `
		WITH RECURSIVE history AS (
			SELECT id, branch_id, predecessor_id, title, body, display_time, event_kind, 0 AS distance
			FROM events
			WHERE id = ?

			UNION ALL

			SELECT event.id, event.branch_id, event.predecessor_id, event.title, event.body,
				event.display_time, event.event_kind, history.distance + 1
			FROM events AS event
			JOIN history ON event.id = history.predecessor_id
		)
		SELECT id, branch_id, predecessor_id, title, body, display_time, event_kind
		FROM history
		ORDER BY distance DESC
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
			SELECT id, predecessor_id FROM events WHERE id = ?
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
			SELECT id, predecessor_id, 0 AS distance FROM events WHERE id = ?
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
	idSet := make(map[string]struct{}, len(eventIDs))
	uniqueIDs := make([]string, 0, len(eventIDs))
	for _, id := range eventIDs {
		if _, exists := idSet[id]; exists {
			continue
		}
		idSet[id] = struct{}{}
		uniqueIDs = append(uniqueIDs, id)
	}

	const chunkSize = 400
	events := make([]app.Event, 0, len(uniqueIDs))
	for start := 0; start < len(uniqueIDs); start += chunkSize {
		end := start + chunkSize
		if end > len(uniqueIDs) {
			end = len(uniqueIDs)
		}
		chunk := uniqueIDs[start:end]
		args := make([]any, len(chunk))
		placeholders := make([]string, len(chunk))
		for i, id := range chunk {
			placeholders[i] = "?"
			args[i] = id
		}
		rows, err := r.tx.QueryContext(ctx, fmt.Sprintf(`
			SELECT id, branch_id, predecessor_id, title, body, display_time, event_kind
			FROM events
			WHERE id IN (%s)
		`, strings.Join(placeholders, ",")), args...)
		if err != nil {
			return nil, fmt.Errorf("read events by ids: %w", err)
		}
		for rows.Next() {
			event, err := storeutil.ScanEventBase(rows)
			if err != nil {
				rows.Close()
				return nil, fmt.Errorf("scan event by id: %w", err)
			}
			events = append(events, event)
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return nil, fmt.Errorf("read events by ids: %w", err)
		}
		rows.Close()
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
		WHERE branch.book_id = ?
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
	idSet := make(map[string]struct{}, len(eventIDs))
	uniqueIDs := make([]string, 0, len(eventIDs))
	for _, id := range eventIDs {
		if _, exists := idSet[id]; exists {
			continue
		}
		idSet[id] = struct{}{}
		uniqueIDs = append(uniqueIDs, id)
	}

	const chunkSize = 400
	edges := make([]app.CausalEdge, 0)
	for start := 0; start < len(uniqueIDs); start += chunkSize {
		end := start + chunkSize
		if end > len(uniqueIDs) {
			end = len(uniqueIDs)
		}
		chunk := uniqueIDs[start:end]
		args := make([]any, len(chunk))
		placeholders := make([]string, len(chunk))
		for i, id := range chunk {
			placeholders[i] = "?"
			args[i] = id
		}
		rows, err := r.tx.QueryContext(ctx, fmt.Sprintf(`
			SELECT source_event_id, target_event_id, explanation
			FROM causal_edges
			WHERE source_event_id IN (%s)
			ORDER BY source_event_id, target_event_id
		`, strings.Join(placeholders, ",")), args...)
		if err != nil {
			return nil, fmt.Errorf("read causal edges: %w", err)
		}
		for rows.Next() {
			edge, err := storeutil.ScanCausalEdge(rows)
			if err != nil {
				rows.Close()
				return nil, fmt.Errorf("scan causal edge: %w", err)
			}
			if _, ok := idSet[edge.TargetEventID]; !ok {
				continue
			}
			edges = append(edges, edge)
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return nil, fmt.Errorf("read causal edges: %w", err)
		}
		rows.Close()
	}
	storeutil.SortCausalEdges(edges)
	return edges, nil
}

func (r *repo) LoadCausalEdgesByTargets(ctx context.Context, targetEventIDs []string) ([]app.CausalEdge, error) {
	if len(targetEventIDs) == 0 {
		return make([]app.CausalEdge, 0), nil
	}
	idSet := make(map[string]struct{}, len(targetEventIDs))
	uniqueIDs := make([]string, 0, len(targetEventIDs))
	for _, id := range targetEventIDs {
		if _, exists := idSet[id]; exists {
			continue
		}
		idSet[id] = struct{}{}
		uniqueIDs = append(uniqueIDs, id)
	}

	const chunkSize = 400
	edges := make([]app.CausalEdge, 0)
	for start := 0; start < len(uniqueIDs); start += chunkSize {
		end := start + chunkSize
		if end > len(uniqueIDs) {
			end = len(uniqueIDs)
		}
		chunk := uniqueIDs[start:end]
		args := make([]any, len(chunk))
		placeholders := make([]string, len(chunk))
		for i, id := range chunk {
			placeholders[i] = "?"
			args[i] = id
		}
		rows, err := r.tx.QueryContext(ctx, fmt.Sprintf(`
			SELECT source_event_id, target_event_id, explanation
			FROM causal_edges
			WHERE target_event_id IN (%s)
			ORDER BY source_event_id, target_event_id
		`, strings.Join(placeholders, ",")), args...)
		if err != nil {
			return nil, fmt.Errorf("read causal edges by targets: %w", err)
		}
		for rows.Next() {
			edge, err := storeutil.ScanCausalEdge(rows)
			if err != nil {
				rows.Close()
				return nil, fmt.Errorf("scan causal edge: %w", err)
			}
			edges = append(edges, edge)
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return nil, fmt.Errorf("read causal edges by targets: %w", err)
		}
		rows.Close()
	}
	storeutil.SortCausalEdges(edges)
	return edges, nil
}

func (r *repo) LoadBookCausalEdges(ctx context.Context, bookID string) ([]app.CausalEdge, error) {
	rows, err := r.tx.QueryContext(ctx, `
		SELECT edge.source_event_id, edge.target_event_id, edge.explanation
		FROM causal_edges AS edge
		JOIN events AS source_event ON source_event.id = edge.source_event_id
		JOIN branches AS source_branch ON source_branch.id = source_event.branch_id
		WHERE source_branch.book_id = ?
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
	err := r.tx.QueryRowContext(ctx, "SELECT revision, change_version FROM books WHERE id = ?", bookID).Scan(&versions.Revision, &versions.ChangeVersion)
	if errors.Is(err, sql.ErrNoRows) {
		return app.BookVersions{}, app.ErrNotFound
	}
	if err != nil {
		return app.BookVersions{}, fmt.Errorf("lock book: %w", err)
	}
	return versions, nil
}

func (r *repo) LockBranch(ctx context.Context, bookID, branchID string) (app.Branch, error) {
	return r.GetBranch(ctx, bookID, branchID)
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
	ts := formatTime(now)
	if _, err := r.tx.ExecContext(ctx, `
		INSERT INTO books (id, title, description, visibility, created_at, updated_at, baseline_branch_id, revision, change_version)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
	`, book.ID, book.Title, book.Description, book.Visibility, ts, ts, book.BaselineBranchID, book.Revision, changeVersion); err != nil {
		return app.Book{}, fmt.Errorf("insert book: %w", err)
	}
	if _, err := r.tx.ExecContext(ctx, `
		INSERT INTO branches (id, book_id, name, baseline)
		VALUES (?, ?, ?, 1)
	`, baseline.ID, baseline.BookID, baseline.Name); err != nil {
		return app.Book{}, fmt.Errorf("insert baseline branch: %w", err)
	}
	return r.GetBook(ctx, book.ID)
}

func (r *repo) InsertFork(ctx context.Context, branch app.Branch, now time.Time) (app.Branch, error) {
	if _, err := r.tx.ExecContext(ctx, `
		INSERT INTO branches (
			id, book_id, name, head_event_id, baseline, parent_branch_id, fork_event_id, hypothesis
		)
		VALUES (?, ?, ?, ?, 0, ?, ?, ?)
	`, branch.ID, branch.BookID, branch.Name, branch.HeadEventID, branch.ParentBranchID, branch.ForkEventID, branch.Hypothesis); err != nil {
		return app.Branch{}, fmt.Errorf("insert fork branch: %w", err)
	}
	if _, err := r.tx.ExecContext(ctx, `
		UPDATE books
		SET updated_at = MAX(updated_at, ?), change_version = change_version + 1
		WHERE id = ?
	`, formatTime(now), branch.BookID); err != nil {
		return app.Branch{}, fmt.Errorf("touch book: %w", err)
	}
	return r.GetBranch(ctx, branch.BookID, branch.ID)
}

func jsonEqual(a, b []byte) bool {
	var left, right any
	leftDec := json.NewDecoder(bytes.NewReader(a))
	leftDec.UseNumber()
	if err := leftDec.Decode(&left); err != nil {
		return false
	}
	rightDec := json.NewDecoder(bytes.NewReader(b))
	rightDec.UseNumber()
	if err := rightDec.Decode(&right); err != nil {
		return false
	}
	return reflect.DeepEqual(left, right)
}

func (r *repo) LookupAppendOperation(
	ctx context.Context,
	branchID, operationID string,
	canonicalPayload []byte,
) (bool, bool, []byte, bool, error) {
	var storedPayload string
	var storedResult sql.NullString
	err := r.tx.QueryRowContext(ctx, `
		SELECT request_payload, result
		FROM append_operations
		WHERE branch_id = ? AND operation_id = ?
	`, branchID, operationID).Scan(&storedPayload, &storedResult)
	if errors.Is(err, sql.ErrNoRows) {
		return false, false, nil, false, nil
	}
	if err != nil {
		return false, false, nil, false, fmt.Errorf("read append operation: %w", err)
	}
	matches := jsonEqual([]byte(storedPayload), canonicalPayload)
	if storedResult.Valid {
		return true, matches, []byte(storedResult.String), true, nil
	}
	return true, matches, nil, false, nil
}

func (r *repo) InsertEvent(ctx context.Context, event app.Event, createdAt time.Time) error {
	var predecessorID any
	if event.PredecessorID != nil {
		predecessorID = *event.PredecessorID
	}
	if _, err := r.tx.ExecContext(ctx, `
		INSERT INTO events (id, branch_id, predecessor_id, title, body, display_time, event_kind, created_at)
		VALUES (?, ?, ?, ?, ?, NULLIF(?, ''), ?, ?)
	`, event.ID, event.BranchID, predecessorID, event.Title, event.Body, event.DisplayTime, event.Kind, formatTime(createdAt)); err != nil {
		return fmt.Errorf("insert event: %w", err)
	}
	for position, source := range event.Sources {
		if _, err := r.tx.ExecContext(ctx, `
			INSERT INTO event_sources (event_id, position, label, url)
			VALUES (?, ?, ?, NULLIF(?, ''))
		`, event.ID, position, source.Label, source.URL); err != nil {
			return fmt.Errorf("insert event source: %w", err)
		}
	}
	return nil
}

func (r *repo) InsertCausalEdge(ctx context.Context, edge app.CausalEdge) error {
	if _, err := r.tx.ExecContext(ctx, `
		INSERT INTO causal_edges (source_event_id, target_event_id, explanation)
		VALUES (?, ?, ?)
	`, edge.SourceEventID, edge.TargetEventID, edge.Explanation); err != nil {
		return fmt.Errorf("insert causal edge: %w", err)
	}
	return nil
}

func (r *repo) UpdateBranchHead(ctx context.Context, bookID, branchID, headEventID string, now time.Time) error {
	if _, err := r.tx.ExecContext(ctx, `
		UPDATE branches SET head_event_id = ? WHERE id = ?
	`, headEventID, branchID); err != nil {
		return fmt.Errorf("advance branch: %w", err)
	}
	if _, err := r.tx.ExecContext(ctx, `
		UPDATE books
		SET
			updated_at = MAX(updated_at, ?),
			latest_append_branch_id = ?,
			latest_append_event_id = ?,
			change_version = change_version + 1
		WHERE id = ?
	`, formatTime(now), branchID, headEventID, bookID); err != nil {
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
		VALUES (?, ?, ?, ?, ?, ?)
	`, branchID, operationID, string(canonicalPayload), eventID, string(resultJSON), formatTime(createdAt)); err != nil {
		return fmt.Errorf("record append operation: %w", err)
	}
	return nil
}

func (r *repo) UpdateBook(ctx context.Context, bookID, title, description, visibility string, now time.Time) (int64, error) {
	var revision int64
	err := r.tx.QueryRowContext(ctx, `
		UPDATE books
		SET
			title = ?,
			description = ?,
			visibility = COALESCE(NULLIF(?, ''), visibility),
			revision = revision + 1,
			change_version = change_version + 1,
			updated_at = MAX(updated_at, ?)
		WHERE id = ?
		RETURNING revision
	`, title, description, visibility, formatTime(now), bookID).Scan(&revision)
	if err != nil {
		return 0, fmt.Errorf("update book: %w", err)
	}
	return revision, nil
}

func (r *repo) UpdateBranch(ctx context.Context, bookID, branchID, name, hypothesis string) (app.Branch, error) {
	if _, err := r.tx.ExecContext(ctx, `
		UPDATE branches SET name = ?, hypothesis = ? WHERE book_id = ? AND id = ?
	`, name, hypothesis, bookID, branchID); err != nil {
		return app.Branch{}, fmt.Errorf("update branch: %w", err)
	}
	return r.GetBranch(ctx, bookID, branchID)
}

func (r *repo) BumpBookRevision(ctx context.Context, bookID string, now time.Time) (int64, error) {
	var revision int64
	err := r.tx.QueryRowContext(ctx, `
		UPDATE books
		SET revision = revision + 1, change_version = change_version + 1, updated_at = MAX(updated_at, ?)
		WHERE id = ?
		RETURNING revision
	`, formatTime(now), bookID).Scan(&revision)
	if err != nil {
		return 0, fmt.Errorf("bump book revision: %w", err)
	}
	return revision, nil
}

func (r *repo) UpdateEvent(ctx context.Context, bookID, eventID string, input app.EventInput) error {
	res, err := r.tx.ExecContext(ctx, `
		UPDATE events
		SET title = ?, body = ?, display_time = NULLIF(?, '')
		WHERE id = ? AND branch_id IN (SELECT id FROM branches WHERE book_id = ?)
	`, input.Title, input.Body, input.DisplayTime, eventID, bookID)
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
		DELETE FROM event_sources WHERE event_id = ?
	`, eventID); err != nil {
		return fmt.Errorf("replace event sources: %w", err)
	}
	for position, source := range input.Sources {
		if _, err := r.tx.ExecContext(ctx, `
			INSERT INTO event_sources (event_id, position, label, url)
			VALUES (?, ?, ?, NULLIF(?, ''))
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
			WHERE id = ?

			UNION ALL

			SELECT event.id
			FROM events AS event
			JOIN descendants ON event.predecessor_id = descendants.id
		)
		SELECT
			branch.id, branch.book_id, branch.name, branch.head_event_id,
			branch.baseline, branch.parent_branch_id, branch.fork_event_id, branch.hypothesis
		FROM branches AS branch
		WHERE branch.book_id = ?
		  AND branch.head_event_id IN (SELECT id FROM descendants)
	`, eventID, bookID)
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
			WHERE dependent.book_id = ?
			  AND dependent.id <> ?
			  AND (
				dependent.parent_branch_id = ?
				OR dependent.head_event_id IN (SELECT id FROM events WHERE branch_id = ?)
				OR dependent.fork_event_id IN (SELECT id FROM events WHERE branch_id = ?)
			  )
		)
	`, bookID, branchID, branchID, branchID, branchID).Scan(&hasDependents); err != nil {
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
			updated_at = MAX(updated_at, ?),
			latest_append_branch_id = CASE WHEN latest_append_branch_id = ? THEN NULL ELSE latest_append_branch_id END,
			latest_append_event_id = CASE WHEN latest_append_branch_id = ? THEN NULL ELSE latest_append_event_id END
		WHERE id = ?
		RETURNING revision
	`, formatTime(now), branchID, branchID, bookID).Scan(&revision)
	if err != nil {
		return 0, fmt.Errorf("prepare branch deletion: %w", err)
	}
	if _, err := r.tx.ExecContext(ctx, `
		DELETE FROM causal_edges
		WHERE source_event_id IN (SELECT id FROM events WHERE branch_id = ?)
		   OR target_event_id IN (SELECT id FROM events WHERE branch_id = ?)
	`, branchID, branchID); err != nil {
		return 0, fmt.Errorf("delete branch causal edges: %w", err)
	}
	if _, err := r.tx.ExecContext(ctx, `DELETE FROM append_operations WHERE branch_id = ?`, branchID); err != nil {
		return 0, fmt.Errorf("delete branch append operations: %w", err)
	}
	if _, err := r.tx.ExecContext(ctx, `UPDATE branches SET head_event_id = NULL WHERE id = ?`, branchID); err != nil {
		return 0, fmt.Errorf("detach branch head: %w", err)
	}
	if _, err := r.tx.ExecContext(ctx, `DELETE FROM events WHERE branch_id = ?`, branchID); err != nil {
		return 0, fmt.Errorf("delete branch events: %w", err)
	}
	if _, err := r.tx.ExecContext(ctx, `DELETE FROM branches WHERE book_id = ? AND id = ?`, bookID, branchID); err != nil {
		return 0, fmt.Errorf("delete branch: %w", err)
	}
	return revision, nil
}

func (r *repo) DeleteBook(ctx context.Context, bookID string) error {
	if _, err := r.tx.ExecContext(ctx, `
		DELETE FROM append_operations
		WHERE branch_id IN (SELECT id FROM branches WHERE book_id = ?)
	`, bookID); err != nil {
		return fmt.Errorf("delete book append operations: %w", err)
	}
	if _, err := r.tx.ExecContext(ctx, `
		DELETE FROM causal_edges
		WHERE source_event_id IN (
			SELECT event.id FROM events AS event JOIN branches AS branch ON branch.id = event.branch_id WHERE branch.book_id = ?
		)
		OR target_event_id IN (
			SELECT event.id FROM events AS event JOIN branches AS branch ON branch.id = event.branch_id WHERE branch.book_id = ?
		)
	`, bookID, bookID); err != nil {
		return fmt.Errorf("delete book causal edges: %w", err)
	}
	if _, err := r.tx.ExecContext(ctx, `
		UPDATE books SET latest_append_branch_id = NULL, latest_append_event_id = NULL WHERE id = ?
	`, bookID); err != nil {
		return fmt.Errorf("clear book latest append: %w", err)
	}
	// Preserve parent_branch_id and fork_event_id on non-baseline branches so their CHECK constraints stay valid until deletion.
	if _, err := r.tx.ExecContext(ctx, `
		UPDATE branches SET head_event_id = NULL WHERE book_id = ?
	`, bookID); err != nil {
		return fmt.Errorf("detach book branch heads: %w", err)
	}
	if _, err := r.tx.ExecContext(ctx, `
		DELETE FROM events WHERE branch_id IN (SELECT id FROM branches WHERE book_id = ?)
	`, bookID); err != nil {
		return fmt.Errorf("delete book events: %w", err)
	}
	if _, err := r.tx.ExecContext(ctx, `DELETE FROM branches WHERE book_id = ?`, bookID); err != nil {
		return fmt.Errorf("delete book branches: %w", err)
	}
	if _, err := r.tx.ExecContext(ctx, `DELETE FROM books WHERE id = ?`, bookID); err != nil {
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
	ts := formatTime(book.UpdatedAt)
	if _, err := r.tx.ExecContext(ctx, `
		INSERT INTO books (id, title, description, visibility, created_at, updated_at, baseline_branch_id, revision, change_version)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
	`, book.ID, book.Title, book.Description, book.Visibility, ts, ts, book.BaselineBranchID, book.Revision, changeVersion); err != nil {
		return app.Book{}, fmt.Errorf("insert imported book: %w", err)
	}
	branchStmt, err := r.tx.PrepareContext(ctx, `
		INSERT INTO branches (id, book_id, name, head_event_id, baseline, parent_branch_id, fork_event_id, hypothesis)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)
	`)
	if err != nil {
		return app.Book{}, fmt.Errorf("prepare imported branch insert: %w", err)
	}
	defer branchStmt.Close()
	for _, branch := range branches {
		baselineInt := 0
		if branch.Baseline {
			baselineInt = 1
		}
		if _, err := branchStmt.ExecContext(ctx,
			branch.ID, branch.BookID, branch.Name, branch.HeadEventID, baselineInt, branch.ParentBranchID, branch.ForkEventID, branch.Hypothesis,
		); err != nil {
			return app.Book{}, fmt.Errorf("insert imported branch %q: %w", branch.Name, err)
		}
	}
	eventStmt, err := r.tx.PrepareContext(ctx, `
		INSERT INTO events (id, branch_id, predecessor_id, title, body, display_time, event_kind, created_at)
		VALUES (?, ?, ?, ?, ?, NULLIF(?, ''), ?, ?)
	`)
	if err != nil {
		return app.Book{}, fmt.Errorf("prepare imported event insert: %w", err)
	}
	defer eventStmt.Close()
	sourceStmt, err := r.tx.PrepareContext(ctx, `
		INSERT INTO event_sources (event_id, position, label, url)
		VALUES (?, ?, ?, NULLIF(?, ''))
	`)
	if err != nil {
		return app.Book{}, fmt.Errorf("prepare imported source insert: %w", err)
	}
	defer sourceStmt.Close()
	for _, event := range events {
		var predecessorID any
		if event.PredecessorID != nil {
			predecessorID = *event.PredecessorID
		}
		if _, err := eventStmt.ExecContext(ctx,
			event.ID, event.BranchID, predecessorID, event.Title, event.Body, event.DisplayTime, event.Kind, ts,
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
		VALUES (?, ?, ?)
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
