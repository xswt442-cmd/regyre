package app

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
)

const eventHistoryCTE = `
	WITH RECURSIVE history AS (
		SELECT
			id,
			branch_id,
			predecessor_id,
			title,
			body,
			display_time,
			event_kind,
			0 AS distance
		FROM events
		WHERE id = $1

		UNION ALL

		SELECT
			event.id,
			event.branch_id,
			event.predecessor_id,
			event.title,
			event.body,
			event.display_time,
			event.event_kind,
			history.distance + 1
		FROM events AS event
		JOIN history ON event.id = history.predecessor_id
	)`

const branchLineageCTE = `
	WITH RECURSIVE lineage AS (
		SELECT
			id,
			book_id,
			name,
			head_event_id,
			baseline,
			parent_branch_id,
			fork_event_id,
			hypothesis,
			0 AS depth
		FROM branches
		WHERE id = $1 AND book_id = $2

		UNION ALL

		SELECT
			parent.id,
			parent.book_id,
			parent.name,
			parent.head_event_id,
			parent.baseline,
			parent.parent_branch_id,
			parent.fork_event_id,
			parent.hypothesis,
			lineage.depth + 1
		FROM branches AS parent
		JOIN lineage ON parent.id = lineage.parent_branch_id
		WHERE parent.book_id = $2
	)`

type branchHistoryScanner interface {
	Scan(dest ...any) error
}

func scanBranchRow(scanner branchHistoryScanner) (Branch, error) {
	var branch Branch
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
		return Branch{}, err
	}
	branch.HeadEventID = nullableString(headEventID)
	branch.ParentBranchID = nullableString(parentBranchID)
	branch.ForkEventID = nullableString(forkEventID)
	return branch, nil
}

func scanEventRow(scanner branchHistoryScanner) (Event, error) {
	var event Event
	var predecessorID, displayTime sql.NullString
	var sourcesJSON []byte
	if err := scanner.Scan(
		&event.ID,
		&event.BranchID,
		&predecessorID,
		&event.Title,
		&event.Body,
		&displayTime,
		&event.Kind,
		&sourcesJSON,
	); err != nil {
		return Event{}, err
	}
	event.PredecessorID = nullableString(predecessorID)
	event.DisplayTime = displayTime.String
	event.Sources = make([]Source, 0)
	if err := json.Unmarshal(sourcesJSON, &event.Sources); err != nil {
		return Event{}, fmt.Errorf("decode event sources: %w", err)
	}
	return event, nil
}

func loadBranchRecord(
	ctx context.Context,
	tx *sql.Tx,
	bookID, branchID string,
) (Branch, error) {
	branch, err := scanBranchRow(tx.QueryRowContext(ctx, `
		SELECT
			id,
			book_id,
			name,
			head_event_id,
			baseline,
			parent_branch_id,
			fork_event_id,
			hypothesis
		FROM branches
		WHERE id = $1 AND book_id = $2
	`, branchID, bookID))
	if errors.Is(err, sql.ErrNoRows) {
		return Branch{}, ErrNotFound
	}
	if err != nil {
		return Branch{}, fmt.Errorf("get branch: %w", err)
	}
	return branch, nil
}

func readVisibleEvents(
	ctx context.Context,
	tx *sql.Tx,
	headEventID string,
) ([]Event, error) {
	rows, err := tx.QueryContext(ctx, eventHistoryCTE+`
		SELECT
			history.id,
			history.branch_id,
			history.predecessor_id,
			history.title,
			history.body,
			history.display_time,
			history.event_kind,
			COALESCE((
				SELECT jsonb_agg(
					jsonb_build_object('label', source.label, 'url', source.url)
					ORDER BY source.position
				)
				FROM event_sources AS source
				WHERE source.event_id = history.id
			), '[]'::jsonb)
		FROM history
		ORDER BY history.distance DESC
	`, headEventID)
	if err != nil {
		return nil, fmt.Errorf("read branch events: %w", err)
	}
	defer rows.Close()

	events := make([]Event, 0)
	for rows.Next() {
		event, err := scanEventRow(rows)
		if err != nil {
			return nil, fmt.Errorf("read branch event: %w", err)
		}
		events = append(events, event)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("read branch events: %w", err)
	}
	return events, nil
}

func readVisibleCausalityEdges(
	ctx context.Context,
	tx *sql.Tx,
	headEventID string,
	targetEventIDs []string,
) ([]CausalEdge, error) {
	if headEventID == "" || len(targetEventIDs) == 0 {
		return make([]CausalEdge, 0), nil
	}

	rows, err := tx.QueryContext(ctx, eventHistoryCTE+`
		SELECT
			edge.source_event_id,
			edge.target_event_id,
			edge.explanation
		FROM causal_edges AS edge
		JOIN history AS source_history ON source_history.id = edge.source_event_id
		JOIN history AS target_history ON target_history.id = edge.target_event_id
		WHERE target_history.id = ANY($2::text[]::uuid[])
		ORDER BY
			target_history.distance,
			source_history.distance,
			edge.source_event_id,
			edge.target_event_id
	`, headEventID, targetEventIDs)
	if err != nil {
		return nil, fmt.Errorf("read branch causality: %w", err)
	}
	defer rows.Close()

	edges := make([]CausalEdge, 0)
	for rows.Next() {
		var edge CausalEdge
		if err := rows.Scan(
			&edge.SourceEventID,
			&edge.TargetEventID,
			&edge.Explanation,
		); err != nil {
			return nil, fmt.Errorf("read branch causality: %w", err)
		}
		edges = append(edges, edge)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("read branch causality: %w", err)
	}
	return edges, nil
}

func isEventVisible(
	ctx context.Context,
	tx *sql.Tx,
	headEventID, eventID string,
) (bool, error) {
	var visible bool
	if err := tx.QueryRowContext(ctx, eventHistoryCTE+`
		SELECT EXISTS (SELECT 1 FROM history WHERE id = $2)
	`, headEventID, eventID).Scan(&visible); err != nil {
		return false, fmt.Errorf("check event visibility: %w", err)
	}
	return visible, nil
}

func readBranchLineage(
	ctx context.Context,
	tx *sql.Tx,
	bookID, branchID string,
) ([]Branch, error) {
	rows, err := tx.QueryContext(ctx, branchLineageCTE+`
		SELECT
			id,
			book_id,
			name,
			head_event_id,
			baseline,
			parent_branch_id,
			fork_event_id,
			hypothesis
		FROM lineage
		ORDER BY depth DESC
	`, branchID, bookID)
	if err != nil {
		return nil, fmt.Errorf("read branch lineage: %w", err)
	}
	defer rows.Close()

	lineage := make([]Branch, 0)
	for rows.Next() {
		branch, err := scanBranchRow(rows)
		if err != nil {
			return nil, fmt.Errorf("read branch lineage: %w", err)
		}
		lineage = append(lineage, branch)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("read branch lineage: %w", err)
	}
	return lineage, nil
}

// Scope the ancestral hypotheses to the visible history while retaining branch provenance.
func scopeHypotheses(lineage []Branch, visible map[string]struct{}) []BranchHypothesis {
	active := make([]BranchHypothesis, 0)
	for i := range lineage {
		branch := &lineage[i]
		if branch.ForkEventID == nil {
			continue
		}
		if _, ok := visible[*branch.ForkEventID]; !ok {
			branch.Hypothesis = ""
			continue
		}
		active = append(active, BranchHypothesis{
			BranchID: branch.ID, BranchName: branch.Name,
			ForkEventID: *branch.ForkEventID, Hypothesis: branch.Hypothesis,
		})
	}
	return active
}

func (s *Service) ListBranches(ctx context.Context, bookID string) ([]Branch, error) {
	if err := validateUUID("bookId", bookID); err != nil {
		return nil, err
	}

	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{
		Isolation: sql.LevelRepeatableRead,
		ReadOnly:  true,
	})
	if err != nil {
		return nil, fmt.Errorf("begin list branches: %w", err)
	}
	defer tx.Rollback()

	var bookExists bool
	if err := tx.QueryRowContext(ctx, `
		SELECT EXISTS (SELECT 1 FROM books WHERE id = $1)
	`, bookID).Scan(&bookExists); err != nil {
		return nil, fmt.Errorf("check book: %w", err)
	}
	if !bookExists {
		return nil, ErrNotFound
	}

	branches, err := listBookBranches(ctx, tx, bookID)
	if err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, fmt.Errorf("commit list branches: %w", err)
	}
	return branches, nil
}

type branchQuerier interface {
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
}

func listBookBranches(ctx context.Context, query branchQuerier, bookID string) ([]Branch, error) {
	rows, err := query.QueryContext(ctx, `
		SELECT
			id,
			book_id,
			name,
			head_event_id,
			baseline,
			parent_branch_id,
			fork_event_id,
			hypothesis
		FROM branches
		WHERE book_id = $1
		ORDER BY baseline DESC, name, id
	`, bookID)
	if err != nil {
		return nil, fmt.Errorf("list branches: %w", err)
	}
	defer rows.Close()

	branches := make([]Branch, 0)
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
	return branches, nil
}

func (s *Service) ReadBranch(ctx context.Context, bookID, branchID string) (History, error) {
	if err := validateUUID("bookId", bookID); err != nil {
		return History{}, err
	}
	if err := validateUUID("branchId", branchID); err != nil {
		return History{}, err
	}

	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{
		Isolation: sql.LevelRepeatableRead,
		ReadOnly:  true,
	})
	if err != nil {
		return History{}, fmt.Errorf("begin read branch: %w", err)
	}
	defer tx.Rollback()

	history := History{
		Events:           make([]Event, 0),
		Causality:        make([]CausalEdge, 0),
		ActiveHypotheses: make([]BranchHypothesis, 0),
	}
	if err := tx.QueryRowContext(ctx, "SELECT revision FROM books WHERE id = $1", bookID).Scan(&history.Revision); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return History{}, ErrNotFound
		}
		return History{}, err
	}
	history.Branch, err = loadBranchRecord(ctx, tx, bookID, branchID)
	if err != nil {
		return History{}, err
	}

	if history.Branch.HeadEventID != nil {
		history.Events, err = readVisibleEvents(ctx, tx, *history.Branch.HeadEventID)
		if err != nil {
			return History{}, err
		}

		targetEventIDs := make([]string, len(history.Events))
		visible := make(map[string]struct{}, len(history.Events))
		for index, event := range history.Events {
			targetEventIDs[index] = event.ID
			visible[event.ID] = struct{}{}
		}
		if history.Branch.ParentBranchID != nil {
			lineage, err := readBranchLineage(ctx, tx, bookID, branchID)
			if err != nil {
				return History{}, err
			}
			history.ActiveHypotheses = scopeHypotheses(lineage, visible)
		}
		history.Causality, err = readVisibleCausalityEdges(
			ctx,
			tx,
			*history.Branch.HeadEventID,
			targetEventIDs,
		)
		if err != nil {
			return History{}, err
		}
	}

	if err := tx.Commit(); err != nil {
		return History{}, fmt.Errorf("commit read branch: %w", err)
	}
	return history, nil
}
