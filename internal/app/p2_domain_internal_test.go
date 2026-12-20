package app

import (
	"errors"
	"strings"
	"testing"
)

func strPtr(s string) *string { return &s }

func validBaseArchive() BookArchive {
	bookID := "11111111-1111-4111-8111-111111111111"
	baseID := "22222222-2222-4222-8222-222222222222"
	childID := "33333333-3333-4333-8333-333333333333"
	e1 := "44444444-4444-4444-8444-444444444444"
	e2 := "55555555-5555-4555-8555-555555555555"
	c1 := "66666666-6666-4666-8666-666666666666"
	return BookArchive{
		FormatVersion: BookArchiveFormatVersion,
		Book: ArchiveBook{
			ID:               bookID,
			Title:            "Archive Test",
			BaselineBranchID: baseID,
			Visibility:       "private",
		},
		Branches: []Branch{
			{ID: baseID, BookID: bookID, Name: "Baseline", HeadEventID: strPtr(e2), Baseline: true},
			{
				ID:             childID,
				BookID:         bookID,
				Name:           "Alt",
				HeadEventID:    strPtr(c1),
				Baseline:       false,
				ParentBranchID: strPtr(baseID),
				ForkEventID:    strPtr(e1),
				Hypothesis:     "alternative path",
			},
		},
		Events: []Event{
			{ID: e1, BranchID: baseID, Title: "E1", Body: "B1", Sources: []Source{}, Kind: "baseline"},
			{ID: e2, BranchID: baseID, PredecessorID: strPtr(e1), Title: "E2", Body: "B2", Sources: []Source{}, Kind: "baseline"},
			{ID: c1, BranchID: childID, PredecessorID: strPtr(e1), Title: "C1", Body: "CB1", Sources: []Source{}, Kind: "speculation"},
		},
		CausalEdges: []CausalEdge{
			{SourceEventID: e1, TargetEventID: e2, Explanation: "leads to"},
		},
	}
}

func TestNormalizeBookArchiveTopologiesAndLimits(t *testing.T) {
	if _, err := normalizeBookArchive(validBaseArchive()); err != nil {
		t.Fatalf("valid archive rejected: %v", err)
	}

	// Branch cycle.
	t.Run("branch cycle", func(t *testing.T) {
		a := validBaseArchive()
		b3 := "77777777-7777-4777-8777-777777777777"
		a.Branches = append(a.Branches, Branch{
			ID: b3, BookID: a.Book.ID, Name: "Cycle", HeadEventID: strPtr(a.Events[2].ID),
			Baseline: false, ParentBranchID: strPtr(a.Branches[1].ID), ForkEventID: strPtr(a.Events[0].ID), Hypothesis: "cycle",
		})
		a.Branches[1].ParentBranchID = strPtr(b3)
		if _, err := normalizeBookArchive(a); !errors.Is(err, ErrInvalid) {
			t.Fatalf("expected ErrInvalid, got %v", err)
		}
	})

	// Child branch missing hypothesis.
	t.Run("child missing hypothesis", func(t *testing.T) {
		a := validBaseArchive()
		a.Branches[1].Hypothesis = "   "
		if _, err := normalizeBookArchive(a); !errors.Is(err, ErrInvalid) {
			t.Fatalf("expected ErrInvalid, got %v", err)
		}
	})

	// Baseline with hypothesis.
	t.Run("baseline with hypothesis", func(t *testing.T) {
		a := validBaseArchive()
		a.Branches[0].Hypothesis = "forbidden"
		if _, err := normalizeBookArchive(a); !errors.Is(err, ErrInvalid) {
			t.Fatalf("expected ErrInvalid, got %v", err)
		}
	})

	// Fork event not visible on parent branch.
	t.Run("invisible fork point", func(t *testing.T) {
		a := validBaseArchive()
		// Add event on child and fork grandchild from an unrelated baseline event not on child.
		b3 := "77777777-7777-4777-8777-777777777777"
		a.Branches = append(a.Branches, Branch{
			ID: b3, BookID: a.Book.ID, Name: "Grandchild", HeadEventID: strPtr(a.Events[1].ID),
			Baseline: false, ParentBranchID: strPtr(a.Branches[1].ID), ForkEventID: strPtr(a.Events[1].ID), Hypothesis: "invisible",
		})
		if _, err := normalizeBookArchive(a); !errors.Is(err, ErrInvalid) {
			t.Fatalf("expected ErrInvalid, got %v", err)
		}
	})

	// Dangling event inside same branch (not reachable from head).
	t.Run("dangling event on branch", func(t *testing.T) {
		a := validBaseArchive()
		dangling := "88888888-8888-4888-8888-888888888888"
		a.Events = append(a.Events, Event{
			ID: dangling, BranchID: a.Branches[0].ID, Title: "Dangling", Body: "Body", Sources: []Source{}, Kind: "baseline",
		})
		if _, err := normalizeBookArchive(a); !errors.Is(err, ErrInvalid) {
			t.Fatalf("expected ErrInvalid, got %v", err)
		}
	})

	// Future / cross-branch causal edge.
	t.Run("cross-branch causal edge", func(t *testing.T) {
		a := validBaseArchive()
		a.CausalEdges = append(a.CausalEdges, CausalEdge{
			SourceEventID: a.Events[2].ID, TargetEventID: a.Events[1].ID, Explanation: "cross branch",
		})
		if _, err := normalizeBookArchive(a); !errors.Is(err, ErrInvalid) {
			t.Fatalf("expected ErrInvalid, got %v", err)
		}
	})

	// Duplicate causal edge.
	t.Run("duplicate causal edge", func(t *testing.T) {
		a := validBaseArchive()
		a.CausalEdges = append(a.CausalEdges, a.CausalEdges[0])
		if _, err := normalizeBookArchive(a); !errors.Is(err, ErrInvalid) {
			t.Fatalf("expected ErrInvalid, got %v", err)
		}
	})

	// Mismatched event kind.
	t.Run("mismatched event kind", func(t *testing.T) {
		a := validBaseArchive()
		a.Events[0].Kind = "speculation"
		if _, err := normalizeBookArchive(a); !errors.Is(err, ErrInvalid) {
			t.Fatalf("expected ErrInvalid, got %v", err)
		}
	})

	// Scale limits.
	t.Run("too many sources", func(t *testing.T) {
		a := validBaseArchive()
		sources := make([]Source, maxEventSources+1)
		for i := range sources {
			sources[i] = Source{Label: "S"}
		}
		a.Events[0].Sources = sources
		if _, err := normalizeBookArchive(a); !errors.Is(err, ErrInvalid) {
			t.Fatalf("expected ErrInvalid, got %v", err)
		}
	})
	t.Run("too many batch causal edges", func(t *testing.T) {
		edges := make([]CausalInput, maxBatchCausality+1)
		_, err := normalizeBatchInput(BatchInput{
			OperationID: "op-limit",
			Events:      []BatchEvent{{Key: "k1", EventInput: EventInput{Title: "T", Body: "B"}}},
			Causality:   edges,
		})
		if !errors.Is(err, ErrInvalid) {
			t.Fatalf("expected ErrInvalid, got %v", err)
		}
	})
	t.Run("too long title", func(t *testing.T) {
		_, err := normalizeEventInput(EventInput{
			Title: strings.Repeat("a", maxShortTextLen+1),
			Body:  "body",
		})
		if !errors.Is(err, ErrInvalid) {
			t.Fatalf("expected ErrInvalid, got %v", err)
		}
	})
}

func TestArchiveMarkdownNilAndMissingGuards(t *testing.T) {
	missingID := "99999999-9999-4999-8999-999999999999"
	archive := BookArchive{
		FormatVersion: BookArchiveFormatVersion,
		Book: ArchiveBook{
			ID:               "11111111-1111-4111-8111-111111111111",
			Title:            "Guard Test",
			BaselineBranchID: "22222222-2222-4222-8222-222222222222",
			Visibility:       "private",
		},
		Branches: []Branch{
			{ID: "22222222-2222-4222-8222-222222222222", Name: "Baseline", Baseline: true},
			{
				ID:             "33333333-3333-4333-8333-333333333333",
				Name:           "Orphan Child",
				Baseline:       false,
				ParentBranchID: nil,
				ForkEventID:    nil,
				HeadEventID:    strPtr(missingID),
				Hypothesis:     "orphan",
			},
		},
		CausalEdges: []CausalEdge{
			{SourceEventID: missingID, TargetEventID: "88888888-8888-4888-8888-888888888888", Explanation: "missing"},
		},
	}
	md := archive.Markdown()
	if !strings.Contains(md, "父分支：未知") || !strings.Contains(md, "分叉事件：未知") {
		t.Fatalf("expected unknown parent/fork fallbacks in markdown:\n%s", md)
	}
	if !strings.Contains(md, missingID) {
		t.Fatalf("expected missing event ID fallback in markdown:\n%s", md)
	}
}

func TestScopeHypothesesAndOperationTrim(t *testing.T) {
	lineage := []Branch{
		{ID: "b0", Name: "Baseline", Baseline: true},
		{ID: "b1", Name: "Child", ForkEventID: strPtr("e1"), Hypothesis: "h1"},
		{ID: "b2", Name: "Grandchild", ForkEventID: strPtr("e2"), Hypothesis: "h2"},
	}
	visible := map[string]struct{}{"e1": {}}
	active := scopeHypotheses(lineage, visible)
	if len(active) != 1 || active[0].BranchID != "b1" {
		t.Fatalf("active hypotheses = %+v, want only b1", active)
	}
	if lineage[2].Hypothesis != "" {
		t.Fatalf("expected hidden branch hypothesis cleared, got %q", lineage[2].Hypothesis)
	}

	op, head, err := normalizeAppendOperation("  op-123  ", strPtr("  11111111-1111-4111-8111-111111111111  "))
	if err != nil {
		t.Fatal(err)
	}
	if op != "op-123" || head == nil || *head != "11111111-1111-4111-8111-111111111111" {
		t.Fatalf("normalized = (%q, %v)", op, head)
	}
}
