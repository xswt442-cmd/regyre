package app

import "context"

func scopeHypotheses(lineage []Branch, visible map[string]struct{}) []BranchHypothesis {
	active := make([]BranchHypothesis, 0, len(lineage))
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
			BranchID:    branch.ID,
			BranchName:  branch.Name,
			ForkEventID: *branch.ForkEventID,
			Hypothesis:  branch.Hypothesis,
		})
	}
	return active
}

func (s *Service) ListBranches(ctx context.Context, bookID string) ([]Branch, error) {
	if err := canonicalizeUUID("bookId", &bookID); err != nil {
		return nil, err
	}

	var branches []Branch
	err := s.readBookTx(ctx, bookID, func(repo ReadRepo) error {
		exists, err := repo.BookExists(ctx, bookID)
		if err != nil {
			return err
		}
		if !exists {
			return ErrNotFound
		}
		branches, err = repo.ListBranches(ctx, bookID)
		return err
	})
	return branches, err
}

func (s *Service) ReadBranch(ctx context.Context, bookID, branchID string) (History, error) {
	if err := canonicalizeUUID("bookId", &bookID); err != nil {
		return History{}, err
	}
	if err := canonicalizeUUID("branchId", &branchID); err != nil {
		return History{}, err
	}

	history := History{
		Events:           make([]Event, 0),
		Causality:        make([]CausalEdge, 0),
		ActiveHypotheses: make([]BranchHypothesis, 0),
	}
	err := s.readBookTx(ctx, bookID, func(repo ReadRepo) error {
		book, err := repo.GetBook(ctx, bookID)
		if err != nil {
			return err
		}
		history.Revision = book.Revision
		history.Branch, err = repo.GetBranch(ctx, bookID, branchID)
		if err != nil {
			return err
		}

		if history.Branch.HeadEventID != nil {
			history.Events, err = repo.LoadVisibleEvents(ctx, *history.Branch.HeadEventID)
			if err != nil {
				return err
			}

			visibleIDs := make([]string, len(history.Events))
			visible := make(map[string]struct{}, len(history.Events))
			for index, event := range history.Events {
				visibleIDs[index] = event.ID
				visible[event.ID] = struct{}{}
			}
			if history.Branch.ParentBranchID != nil {
				lineage, err := repo.LoadLineage(ctx, branchID)
				if err != nil {
					return err
				}
				history.ActiveHypotheses = scopeHypotheses(lineage, visible)
			}
			history.Causality, err = repo.LoadCausalEdgesForEvents(ctx, visibleIDs)
			if err != nil {
				return err
			}
		}
		return nil
	})
	return history, err
}
