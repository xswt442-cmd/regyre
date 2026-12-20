package sqlite

import (
	"context"
	"database/sql"
	"errors"
	"fmt"

	"github.com/xswt442-cmd/regyre/internal/app"
	"github.com/xswt442-cmd/regyre/internal/store/storeutil"
)

func (r *repo) attachEventSources(ctx context.Context, events []app.Event) error {
	if len(events) == 0 {
		return nil
	}
	indexByID := make(map[string]int, len(events))
	eventIDs := make([]string, len(events))
	for i := range events {
		events[i].Sources = make([]app.Source, 0)
		indexByID[events[i].ID] = i
		eventIDs[i] = events[i].ID
	}

	_, err := r.forEachIDChunk(eventIDs, func(placeholders string, args []any) error {
		rows, err := r.tx.QueryContext(ctx, fmt.Sprintf(`
			SELECT event_id, label, url
			FROM event_sources
			WHERE event_id IN (%s)
			ORDER BY event_id, position
		`, placeholders), args...)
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
	})
	return err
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
	events := make([]app.Event, 0, len(eventIDs))
	if _, err := r.forEachIDChunk(eventIDs, func(placeholders string, args []any) error {
		rows, err := r.tx.QueryContext(ctx, fmt.Sprintf(`
			SELECT id, branch_id, predecessor_id, title, body, display_time, event_kind
			FROM events
			WHERE id IN (%s)
		`, placeholders), args...)
		if err != nil {
			return fmt.Errorf("read events by ids: %w", err)
		}
		defer rows.Close()
		for rows.Next() {
			event, err := storeutil.ScanEventBase(rows)
			if err != nil {
				return fmt.Errorf("scan event by id: %w", err)
			}
			events = append(events, event)
		}
		if err := rows.Err(); err != nil {
			return fmt.Errorf("read events by ids: %w", err)
		}
		return nil
	}); err != nil {
		return nil, err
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
	for _, id := range eventIDs {
		idSet[id] = struct{}{}
	}
	edges := make([]app.CausalEdge, 0)
	if _, err := r.forEachIDChunk(eventIDs, func(placeholders string, args []any) error {
		rows, err := r.tx.QueryContext(ctx, fmt.Sprintf(`
			SELECT source_event_id, target_event_id, explanation
			FROM causal_edges
			WHERE source_event_id IN (%s)
			ORDER BY source_event_id, target_event_id
		`, placeholders), args...)
		if err != nil {
			return fmt.Errorf("read causal edges: %w", err)
		}
		defer rows.Close()
		for rows.Next() {
			edge, err := storeutil.ScanCausalEdge(rows)
			if err != nil {
				return fmt.Errorf("scan causal edge: %w", err)
			}
			if _, ok := idSet[edge.TargetEventID]; !ok {
				continue
			}
			edges = append(edges, edge)
		}
		if err := rows.Err(); err != nil {
			return fmt.Errorf("read causal edges: %w", err)
		}
		return nil
	}); err != nil {
		return nil, err
	}
	storeutil.SortCausalEdges(edges)
	return edges, nil
}

func (r *repo) LoadCausalEdgesByTargets(ctx context.Context, targetEventIDs []string) ([]app.CausalEdge, error) {
	if len(targetEventIDs) == 0 {
		return make([]app.CausalEdge, 0), nil
	}
	edges := make([]app.CausalEdge, 0)
	if _, err := r.forEachIDChunk(targetEventIDs, func(placeholders string, args []any) error {
		rows, err := r.tx.QueryContext(ctx, fmt.Sprintf(`
			SELECT source_event_id, target_event_id, explanation
			FROM causal_edges
			WHERE target_event_id IN (%s)
			ORDER BY source_event_id, target_event_id
		`, placeholders), args...)
		if err != nil {
			return fmt.Errorf("read causal edges by targets: %w", err)
		}
		defer rows.Close()
		for rows.Next() {
			edge, err := storeutil.ScanCausalEdge(rows)
			if err != nil {
				return fmt.Errorf("scan causal edge: %w", err)
			}
			edges = append(edges, edge)
		}
		if err := rows.Err(); err != nil {
			return fmt.Errorf("read causal edges by targets: %w", err)
		}
		return nil
	}); err != nil {
		return nil, err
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
		edge, err := storeutil.ScanCausalEdge(rows)
		if err != nil {
			return nil, fmt.Errorf("scan book causal edge: %w", err)
		}
		edges = append(edges, edge)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("read book causal edges: %w", err)
	}
	return edges, nil
}
