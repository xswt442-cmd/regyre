package app

import (
	"context"
	"database/sql"
	"fmt"
)

type GraphEdge struct {
	SourceEventID string `json:"sourceEventId"`
	TargetEventID string `json:"targetEventId"`
}

type BookGraph struct {
	Book         Book         `json:"book"`
	Branches     []Branch     `json:"branches"`
	Events       []Event      `json:"events"`
	Predecessors []GraphEdge  `json:"predecessors"`
	Causality    []CausalEdge `json:"causality"`
}

func (s *Service) ReadGraph(ctx context.Context, bookID string) (BookGraph, error) {
	if err := validateUUID("bookId", bookID); err != nil {
		return BookGraph{}, err
	}
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{
		Isolation: sql.LevelRepeatableRead,
		ReadOnly:  true,
	})
	if err != nil {
		return BookGraph{}, fmt.Errorf("begin graph read: %w", err)
	}
	defer tx.Rollback()

	var graph BookGraph
	graph.Book, err = loadBookRecord(ctx, tx, bookID)
	if err != nil {
		return BookGraph{}, err
	}
	graph.Branches, err = listBookBranches(ctx, tx, bookID)
	if err != nil {
		return BookGraph{}, err
	}
	graph.Events, err = readBookEvents(ctx, tx, bookID)
	if err != nil {
		return BookGraph{}, err
	}
	graph.Predecessors = make([]GraphEdge, 0, len(graph.Events))
	for _, event := range graph.Events {
		if event.PredecessorID != nil {
			graph.Predecessors = append(graph.Predecessors, GraphEdge{
				SourceEventID: *event.PredecessorID,
				TargetEventID: event.ID,
			})
		}
	}
	graph.Causality, err = readBookCausality(ctx, tx, bookID)
	if err != nil {
		return BookGraph{}, err
	}
	if err := tx.Commit(); err != nil {
		return BookGraph{}, fmt.Errorf("commit graph read: %w", err)
	}
	return graph, nil
}

func readBookEvents(ctx context.Context, tx *sql.Tx, bookID string) ([]Event, error) {
	rows, err := tx.QueryContext(ctx, `
		SELECT event.id, event.branch_id, event.predecessor_id,
			event.title, event.body, event.display_time, event.event_kind,
			COALESCE((
				SELECT jsonb_agg(
					jsonb_build_object('label', source.label, 'url', source.url)
					ORDER BY source.position
				)
				FROM event_sources AS source
				WHERE source.event_id = event.id
			), '[]'::jsonb)
		FROM events AS event
		JOIN branches AS branch ON branch.id = event.branch_id
		WHERE branch.book_id = $1
		ORDER BY event.id
	`, bookID)
	if err != nil {
		return nil, fmt.Errorf("read graph events: %w", err)
	}
	defer rows.Close()
	events := make([]Event, 0)
	for rows.Next() {
		event, err := scanEventRow(rows)
		if err != nil {
			return nil, fmt.Errorf("scan graph event: %w", err)
		}
		events = append(events, event)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("read graph events: %w", err)
	}
	return events, nil
}

func readBookCausality(ctx context.Context, tx *sql.Tx, bookID string) ([]CausalEdge, error) {
	rows, err := tx.QueryContext(ctx, `
		SELECT edge.source_event_id, edge.target_event_id, edge.explanation
		FROM causal_edges AS edge
		JOIN events AS target_event ON target_event.id = edge.target_event_id
		JOIN branches AS target_branch ON target_branch.id = target_event.branch_id
		WHERE target_branch.book_id = $1
		ORDER BY edge.source_event_id, edge.target_event_id
	`, bookID)
	if err != nil {
		return nil, fmt.Errorf("read graph causality: %w", err)
	}
	defer rows.Close()
	edges := make([]CausalEdge, 0)
	for rows.Next() {
		var edge CausalEdge
		if err := rows.Scan(&edge.SourceEventID, &edge.TargetEventID, &edge.Explanation); err != nil {
			return nil, fmt.Errorf("scan graph causality: %w", err)
		}
		edges = append(edges, edge)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("read graph causality: %w", err)
	}
	return edges, nil
}
