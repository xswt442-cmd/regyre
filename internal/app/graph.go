package app

import "context"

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
	if err := canonicalizeUUID("bookId", &bookID); err != nil {
		return BookGraph{}, err
	}

	var graph BookGraph
	err := s.readBookTx(ctx, bookID, func(repo ReadRepo) error {
		var err error
		graph.Book, err = repo.GetBook(ctx, bookID)
		if err != nil {
			return err
		}
		graph.Branches, err = repo.ListBranches(ctx, bookID)
		if err != nil {
			return err
		}
		graph.Events, err = repo.LoadBookEvents(ctx, bookID)
		if err != nil {
			return err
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
		graph.Causality, err = repo.LoadBookCausalEdges(ctx, bookID)
		return err
	})
	return graph, err
}
