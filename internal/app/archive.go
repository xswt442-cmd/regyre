package app

import (
	"container/heap"
	"context"
	"fmt"
	"sort"
	"strings"
	"time"
)

const BookArchiveFormatVersion = "regyre.book.v1"

type ArchiveBook struct {
	ID               string `json:"id"`
	Title            string `json:"title"`
	Description      string `json:"description"`
	BaselineBranchID string `json:"baselineBranchId"`
	Visibility       string `json:"visibility,omitempty"`
}

type BookArchive struct {
	FormatVersion string       `json:"formatVersion"`
	Book          ArchiveBook  `json:"book"`
	Branches      []Branch     `json:"branches"`
	Events        []Event      `json:"events"`
	CausalEdges   []CausalEdge `json:"causalEdges"`
}

func (s *Service) ExportBook(ctx context.Context, bookID string) (BookArchive, error) {
	if IsPublicRead(ctx) {
		return BookArchive{}, ErrUnauthorized
	}
	if err := canonicalizeUUID("bookId", &bookID); err != nil {
		return BookArchive{}, err
	}

	archive := BookArchive{
		FormatVersion: BookArchiveFormatVersion,
		Branches:      make([]Branch, 0),
		Events:        make([]Event, 0),
		CausalEdges:   make([]CausalEdge, 0),
	}
	err := s.readBookTx(ctx, bookID, func(repo ReadRepo, book Book) error {
		var err error
		archive.Book = ArchiveBook{
			ID:               book.ID,
			Title:            book.Title,
			Description:      book.Description,
			BaselineBranchID: book.BaselineBranchID,
			Visibility:       book.Visibility,
		}
		archive.Branches, err = repo.ListBranches(ctx, bookID)
		if err != nil {
			return err
		}
		archive.Branches, err = orderBranches(archive.Branches)
		if err != nil {
			return fmt.Errorf("order archive branches: %w", err)
		}
		archive.Events, err = repo.LoadBookEvents(ctx, bookID)
		if err != nil {
			return err
		}
		archive.Events, err = orderEvents(archive.Events)
		if err != nil {
			return fmt.Errorf("order archive events: %w", err)
		}
		archive.CausalEdges, err = repo.LoadBookCausalEdges(ctx, bookID)
		return err
	})
	if err != nil {
		return BookArchive{}, err
	}
	return archive, nil
}

func (s *Service) ImportBook(ctx context.Context, input BookArchive) (Book, error) {
	archive, err := normalizeBookArchive(input)
	if err != nil {
		return Book{}, err
	}

	now := time.Now().UTC().Truncate(time.Microsecond)
	bookID := newUUID()
	branchIDs := make(map[string]string, len(archive.Branches))
	eventIDs := make(map[string]string, len(archive.Events))
	for _, branch := range archive.Branches {
		branchIDs[branch.ID] = newUUID()
	}
	for _, event := range archive.Events {
		eventIDs[event.ID] = newUUID()
	}

	// Visibility migrations define private as the database default. Import never
	// copies the source visibility into durable state.
	importedBook := Book{
		Revision:         1,
		ChangeVersion:    1,
		ID:               bookID,
		Title:            archive.Book.Title,
		Description:      archive.Book.Description,
		Visibility:       "private",
		UpdatedAt:        now,
		BaselineBranchID: branchIDs[archive.Book.BaselineBranchID],
	}

	importedBranches := make([]Branch, len(archive.Branches))
	for i, branch := range archive.Branches {
		var parentBranchID, forkEventID, headEventID *string
		if branch.ParentBranchID != nil {
			mapped := branchIDs[*branch.ParentBranchID]
			parentBranchID = &mapped
		}
		if branch.ForkEventID != nil {
			mapped := eventIDs[*branch.ForkEventID]
			forkEventID = &mapped
		}
		if branch.HeadEventID != nil {
			mapped := eventIDs[*branch.HeadEventID]
			headEventID = &mapped
		}
		importedBranches[i] = Branch{
			ID:             branchIDs[branch.ID],
			BookID:         bookID,
			Name:           branch.Name,
			HeadEventID:    headEventID,
			Baseline:       branch.Baseline,
			ParentBranchID: parentBranchID,
			ForkEventID:    forkEventID,
			Hypothesis:     branch.Hypothesis,
		}
	}

	importedEvents := make([]Event, len(archive.Events))
	for i, event := range archive.Events {
		var predecessorID *string
		if event.PredecessorID != nil {
			mapped := eventIDs[*event.PredecessorID]
			predecessorID = &mapped
		}
		sources := make([]Source, len(event.Sources))
		copy(sources, event.Sources)
		importedEvents[i] = Event{
			ID:            eventIDs[event.ID],
			BranchID:      branchIDs[event.BranchID],
			PredecessorID: predecessorID,
			Title:         event.Title,
			Body:          event.Body,
			DisplayTime:   event.DisplayTime,
			Sources:       sources,
			Kind:          event.Kind,
		}
	}

	importedEdges := make([]CausalEdge, len(archive.CausalEdges))
	for i, edge := range archive.CausalEdges {
		importedEdges[i] = CausalEdge{
			SourceEventID: eventIDs[edge.SourceEventID],
			TargetEventID: eventIDs[edge.TargetEventID],
			Explanation:   edge.Explanation,
		}
	}

	var created Book
	err = s.store.WriteTx(ctx, func(repo WriteRepo) error {
		var err error
		created, err = repo.ImportBook(ctx, importedBook, importedBranches, importedEvents, importedEdges)
		return err
	})
	return created, err
}

func normalizeBookArchive(input BookArchive) (BookArchive, error) {
	if input.FormatVersion != BookArchiveFormatVersion {
		return BookArchive{}, fmt.Errorf(
			"%w: unsupported formatVersion %q",
			ErrInvalid,
			input.FormatVersion,
		)
	}

	bookID, err := canonicalUUID(strings.TrimSpace(input.Book.ID))
	if err != nil {
		return BookArchive{}, fmt.Errorf("%w: book id must be a UUID", ErrInvalid)
	}
	title := strings.TrimSpace(input.Book.Title)
	if title == "" {
		return BookArchive{}, fmt.Errorf("%w: book title is required", ErrInvalid)
	}
	if err := validatePersistedText("book title", title); err != nil {
		return BookArchive{}, err
	}
	if err := validateTextLength("book title", title, maxShortTextLen); err != nil {
		return BookArchive{}, err
	}
	if err := validatePersistedText("book description", input.Book.Description); err != nil {
		return BookArchive{}, err
	}
	if err := validateTextLength("book description", input.Book.Description, maxMediumTextLen); err != nil {
		return BookArchive{}, err
	}
	baselineBranchID, err := canonicalUUID(strings.TrimSpace(input.Book.BaselineBranchID))
	if err != nil {
		return BookArchive{}, fmt.Errorf("%w: baselineBranchId must be a UUID", ErrInvalid)
	}
	visibility := strings.TrimSpace(input.Book.Visibility)
	if visibility == "" {
		visibility = "private"
	}
	if visibility != "private" && visibility != "public" {
		return BookArchive{}, fmt.Errorf("%w: visibility must be private or public", ErrInvalid)
	}
	if len(input.Branches) == 0 {
		return BookArchive{}, fmt.Errorf("%w: at least one branch is required", ErrInvalid)
	}
	if len(input.Branches) > maxArchiveBranches {
		return BookArchive{}, fmt.Errorf("%w: at most %d branches are allowed", ErrInvalid, maxArchiveBranches)
	}
	if input.Events == nil {
		return BookArchive{}, fmt.Errorf("%w: events array is required", ErrInvalid)
	}
	if len(input.Events) > maxArchiveEvents {
		return BookArchive{}, fmt.Errorf("%w: at most %d events are allowed", ErrInvalid, maxArchiveEvents)
	}
	if input.CausalEdges == nil {
		return BookArchive{}, fmt.Errorf("%w: causalEdges array is required", ErrInvalid)
	}
	if len(input.CausalEdges) > maxArchiveCausalEdges {
		return BookArchive{}, fmt.Errorf("%w: at most %d causal edges are allowed", ErrInvalid, maxArchiveCausalEdges)
	}

	branches, branchIndexes, orderedBranches, err := normalizeArchiveBranches(input.Branches, bookID, baselineBranchID)
	if err != nil {
		return BookArchive{}, err
	}

	events, eventIndexes, orderedEvents, predecessors, err := normalizeArchiveEvents(input.Events, branches, branchIndexes)
	if err != nil {
		return BookArchive{}, err
	}

	tin, tout, err := validateArchiveBranchTopology(branches, branchIndexes, events, eventIndexes, predecessors)
	if err != nil {
		return BookArchive{}, err
	}

	edges, err := normalizeArchiveCausalEdges(input.CausalEdges, events, eventIndexes, tin, tout)
	if err != nil {
		return BookArchive{}, err
	}

	return BookArchive{
		FormatVersion: BookArchiveFormatVersion,
		Book: ArchiveBook{
			ID:               bookID,
			Title:            title,
			Description:      input.Book.Description,
			BaselineBranchID: baselineBranchID,
			Visibility:       visibility,
		},
		Branches:    orderedBranches,
		Events:      orderedEvents,
		CausalEdges: edges,
	}, nil
}

func normalizeArchiveBranches(
	inputBranches []Branch,
	bookID, baselineBranchID string,
) ([]Branch, map[string]int, []Branch, error) {
	branches := make([]Branch, len(inputBranches))
	branchIndexes := make(map[string]int, len(inputBranches))
	baselineBranches := make([]string, 0, 1)
	var err error
	for index, branch := range inputBranches {
		branch.ID, err = canonicalUUID(strings.TrimSpace(branch.ID))
		if err != nil {
			return nil, nil, nil, fmt.Errorf("%w: branch id must be a UUID", ErrInvalid)
		}
		if _, exists := branchIndexes[branch.ID]; exists {
			return nil, nil, nil, fmt.Errorf("%w: duplicate branch id %s", ErrInvalid, branch.ID)
		}
		branch.BookID, err = canonicalUUID(strings.TrimSpace(branch.BookID))
		if err != nil || branch.BookID != bookID {
			return nil, nil, nil, fmt.Errorf("%w: branch %s has an invalid bookId", ErrInvalid, branch.ID)
		}
		branch.Name, err = normalizeRequiredText("branch name", branch.Name, maxShortTextLen)
		if err != nil {
			return nil, nil, nil, err
		}
		branch.Hypothesis = strings.TrimSpace(branch.Hypothesis)
		if err := validateOptionalText("branch hypothesis", branch.Hypothesis, maxMediumTextLen); err != nil {
			return nil, nil, nil, err
		}
		branch.HeadEventID, err = normalizeArchiveOptionalUUID("headEventId", branch.HeadEventID)
		if err != nil {
			return nil, nil, nil, err
		}
		branch.ParentBranchID, err = normalizeArchiveOptionalUUID("parentBranchId", branch.ParentBranchID)
		if err != nil {
			return nil, nil, nil, err
		}
		branch.ForkEventID, err = normalizeArchiveOptionalUUID("forkEventId", branch.ForkEventID)
		if err != nil {
			return nil, nil, nil, err
		}

		if branch.Baseline {
			if branch.ParentBranchID != nil || branch.ForkEventID != nil || branch.Hypothesis != "" {
				return nil, nil, nil, fmt.Errorf(
					"%w: baseline branch %s cannot have a parent, fork event, or hypothesis",
					ErrInvalid,
					branch.ID,
				)
			}
			baselineBranches = append(baselineBranches, branch.ID)
		} else if branch.ParentBranchID == nil || branch.ForkEventID == nil || branch.Hypothesis == "" {
			return nil, nil, nil, fmt.Errorf(
				"%w: child branch %s requires parentBranchId, forkEventId, and hypothesis",
				ErrInvalid,
				branch.ID,
			)
		}

		branchIndexes[branch.ID] = index
		branches[index] = branch
	}
	if len(baselineBranches) != 1 || baselineBranches[0] != baselineBranchID {
		return nil, nil, nil, fmt.Errorf("%w: baselineBranchId must identify the only baseline branch", ErrInvalid)
	}
	orderedBranches, err := orderBranches(branches)
	if err != nil {
		return nil, nil, nil, fmt.Errorf("%w: invalid branch topology: %v", ErrInvalid, err)
	}
	return branches, branchIndexes, orderedBranches, nil
}

func normalizeArchiveEvents(
	inputEvents []Event,
	branches []Branch,
	branchIndexes map[string]int,
) ([]Event, map[string]int, []Event, map[string]*string, error) {
	events := make([]Event, len(inputEvents))
	eventIndexes := make(map[string]int, len(inputEvents))
	var err error
	for index, event := range inputEvents {
		event.ID, err = canonicalUUID(strings.TrimSpace(event.ID))
		if err != nil {
			return nil, nil, nil, nil, fmt.Errorf("%w: event id must be a UUID", ErrInvalid)
		}
		if _, exists := eventIndexes[event.ID]; exists {
			return nil, nil, nil, nil, fmt.Errorf("%w: duplicate event id %s", ErrInvalid, event.ID)
		}
		event.BranchID, err = canonicalUUID(strings.TrimSpace(event.BranchID))
		if err != nil {
			return nil, nil, nil, nil, fmt.Errorf("%w: event %s branchId must be a UUID", ErrInvalid, event.ID)
		}
		branchIndex, exists := branchIndexes[event.BranchID]
		if !exists {
			return nil, nil, nil, nil, fmt.Errorf("%w: event %s references a missing branch", ErrInvalid, event.ID)
		}
		event.PredecessorID, err = normalizeArchiveOptionalUUID("predecessorId", event.PredecessorID)
		if err != nil {
			return nil, nil, nil, nil, err
		}
		if event.Sources == nil {
			return nil, nil, nil, nil, fmt.Errorf("%w: event %s sources array is required", ErrInvalid, event.ID)
		}
		normalizedEvent, err := normalizeEventInput(EventInput{
			Title:       event.Title,
			Body:        event.Body,
			DisplayTime: event.DisplayTime,
			Sources:     event.Sources,
		})
		if err != nil {
			return nil, nil, nil, nil, fmt.Errorf("event %s: %w", event.ID, err)
		}
		event.Title = normalizedEvent.Title
		event.Body = normalizedEvent.Body
		event.DisplayTime = normalizedEvent.DisplayTime
		event.Sources = normalizedEvent.Sources
		event.Kind = strings.TrimSpace(event.Kind)
		if event.Kind != "baseline" && event.Kind != "speculation" {
			return nil, nil, nil, nil, fmt.Errorf("%w: event %s has an invalid kind", ErrInvalid, event.ID)
		}
		if branches[branchIndex].Baseline != (event.Kind == "baseline") {
			return nil, nil, nil, nil, fmt.Errorf(
				"%w: event %s kind does not match its branch",
				ErrInvalid,
				event.ID,
			)
		}
		eventIndexes[event.ID] = index
		events[index] = event
	}

	predecessors := make(map[string]*string, len(events))
	for _, event := range events {
		if event.PredecessorID != nil {
			if *event.PredecessorID == event.ID {
				return nil, nil, nil, nil, fmt.Errorf("%w: event %s cannot precede itself", ErrInvalid, event.ID)
			}
			if _, exists := eventIndexes[*event.PredecessorID]; !exists {
				return nil, nil, nil, nil, fmt.Errorf(
					"%w: event %s references a missing predecessor",
					ErrInvalid,
					event.ID,
				)
			}
		}
		predecessors[event.ID] = event.PredecessorID
	}
	orderedEvents, err := orderEvents(events)
	if err != nil {
		return nil, nil, nil, nil, fmt.Errorf("%w: invalid predecessor topology: %v", ErrInvalid, err)
	}
	return events, eventIndexes, orderedEvents, predecessors, nil
}

func validateArchiveBranchTopology(
	branches []Branch,
	branchIndexes map[string]int,
	events []Event,
	eventIndexes map[string]int,
	predecessors map[string]*string,
) (map[string]int, map[string]int, error) {
	childrenByPredecessor := make(map[string][]string, len(events))
	roots := make([]string, 0, len(branches))
	for _, event := range events {
		if event.PredecessorID == nil {
			roots = append(roots, event.ID)
		} else {
			childrenByPredecessor[*event.PredecessorID] = append(childrenByPredecessor[*event.PredecessorID], event.ID)
		}
	}
	tin, tout := computeEventIntervals(roots, childrenByPredecessor, len(events))

	ownedEvents := make(map[string][]string, len(branches))
	for _, event := range events {
		ownedEvents[event.BranchID] = append(ownedEvents[event.BranchID], event.ID)
	}
	for _, branch := range branches {
		for _, eventID := range ownedEvents[branch.ID] {
			predecessorID := predecessors[eventID]
			if branch.Baseline {
				if predecessorID != nil && events[eventIndexes[*predecessorID]].BranchID != branch.ID {
					return nil, nil, fmt.Errorf(
						"%w: baseline event %s has a predecessor outside its branch",
						ErrInvalid,
						eventID,
					)
				}
				continue
			}
			if predecessorID == nil ||
				(*predecessorID != *branch.ForkEventID &&
					events[eventIndexes[*predecessorID]].BranchID != branch.ID) {
				return nil, nil, fmt.Errorf(
					"%w: child event %s must follow its fork event or another event on the same branch",
					ErrInvalid,
					eventID,
				)
			}
		}

		if branch.HeadEventID == nil {
			if !branch.Baseline || len(ownedEvents[branch.ID]) > 0 {
				return nil, nil, fmt.Errorf(
					"%w: branch %s has no valid headEventId",
					ErrInvalid,
					branch.ID,
				)
			}
			continue
		}
		if _, exists := eventIndexes[*branch.HeadEventID]; !exists {
			return nil, nil, fmt.Errorf("%w: branch %s head event is missing", ErrInvalid, branch.ID)
		}
		headEvent := events[eventIndexes[*branch.HeadEventID]]
		if branch.Baseline {
			if headEvent.BranchID != branch.ID {
				return nil, nil, fmt.Errorf(
					"%w: baseline branch %s head must be its own event",
					ErrInvalid,
					branch.ID,
				)
			}
		} else {
			if headEvent.ID != *branch.ForkEventID && headEvent.BranchID != branch.ID {
				return nil, nil, fmt.Errorf(
					"%w: child branch %s head is outside its history",
					ErrInvalid,
					branch.ID,
				)
			}
			if !archiveEventVisibleInterval(*branch.ForkEventID, headEvent.ID, tin, tout) {
				return nil, nil, fmt.Errorf(
					"%w: child branch %s head does not include its fork event",
					ErrInvalid,
					branch.ID,
				)
			}
		}
		for _, eventID := range ownedEvents[branch.ID] {
			if !archiveEventVisibleInterval(eventID, headEvent.ID, tin, tout) {
				return nil, nil, fmt.Errorf(
					"%w: event %s is not visible from branch %s head",
					ErrInvalid,
					eventID,
					branch.ID,
				)
			}
		}
	}

	for _, branch := range branches {
		if branch.Baseline {
			continue
		}
		if _, exists := eventIndexes[*branch.ForkEventID]; !exists {
			return nil, nil, fmt.Errorf("%w: branch %s fork event is missing", ErrInvalid, branch.ID)
		}
		parent := branches[branchIndexes[*branch.ParentBranchID]]
		if parent.HeadEventID == nil ||
			!archiveEventVisibleInterval(*branch.ForkEventID, *parent.HeadEventID, tin, tout) {
			return nil, nil, fmt.Errorf(
				"%w: branch %s fork event is not visible on its parent branch",
				ErrInvalid,
				branch.ID,
			)
		}
	}
	return tin, tout, nil
}

func normalizeArchiveCausalEdges(
	inputEdges []CausalEdge,
	events []Event,
	eventIndexes map[string]int,
	tin, tout map[string]int,
) ([]CausalEdge, error) {
	edges := make([]CausalEdge, len(inputEdges))
	seenEdges := make(map[string]struct{}, len(inputEdges))
	var err error
	for index, edge := range inputEdges {
		edge.SourceEventID, err = canonicalUUID(strings.TrimSpace(edge.SourceEventID))
		if err != nil {
			return nil, fmt.Errorf("%w: causal source id must be a UUID", ErrInvalid)
		}
		edge.TargetEventID, err = canonicalUUID(strings.TrimSpace(edge.TargetEventID))
		if err != nil {
			return nil, fmt.Errorf("%w: causal target id must be a UUID", ErrInvalid)
		}
		if edge.SourceEventID == edge.TargetEventID {
			return nil, fmt.Errorf("%w: causal edge cannot reference the same event twice", ErrInvalid)
		}
		sourceIndex, sourceExists := eventIndexes[edge.SourceEventID]
		targetIndex, targetExists := eventIndexes[edge.TargetEventID]
		if !sourceExists || !targetExists {
			return nil, fmt.Errorf("%w: causal edge references a missing event", ErrInvalid)
		}
		edge.Explanation, err = normalizeRequiredText("causal explanation", edge.Explanation, maxMediumTextLen)
		if err != nil {
			return nil, err
		}
		identity := edge.SourceEventID + "\x00" + edge.TargetEventID
		if _, exists := seenEdges[identity]; exists {
			return nil, fmt.Errorf("%w: duplicate causal edge", ErrInvalid)
		}
		seenEdges[identity] = struct{}{}
		targetPredecessorID := events[targetIndex].PredecessorID
		if targetPredecessorID == nil ||
			!archiveEventVisibleInterval(events[sourceIndex].ID, *targetPredecessorID, tin, tout) {
			return nil, fmt.Errorf(
				"%w: causal source %s is not visible before target %s",
				ErrInvalid,
				edge.SourceEventID,
				edge.TargetEventID,
			)
		}
		edges[index] = edge
	}
	sort.Slice(edges, func(left, right int) bool {
		if edges[left].SourceEventID == edges[right].SourceEventID {
			return edges[left].TargetEventID < edges[right].TargetEventID
		}
		return edges[left].SourceEventID < edges[right].SourceEventID
	})
	return edges, nil
}

func normalizeArchiveOptionalUUID(field string, value *string) (*string, error) {
	if value == nil {
		return nil, nil
	}
	normalized, err := canonicalUUID(strings.TrimSpace(*value))
	if err != nil {
		return nil, fmt.Errorf("%w: %s must be a UUID", ErrInvalid, field)
	}
	return &normalized, nil
}

type branchHeap struct {
	ids  []string
	byID map[string]Branch
}

func (h branchHeap) Len() int { return len(h.ids) }
func (h branchHeap) Less(i, j int) bool {
	left := h.byID[h.ids[i]]
	right := h.byID[h.ids[j]]
	if left.Baseline != right.Baseline {
		return left.Baseline
	}
	if left.Name != right.Name {
		return left.Name < right.Name
	}
	return left.ID < right.ID
}
func (h branchHeap) Swap(i, j int) { h.ids[i], h.ids[j] = h.ids[j], h.ids[i] }
func (h *branchHeap) Push(x any)   { h.ids = append(h.ids, x.(string)) }
func (h *branchHeap) Pop() any {
	old := h.ids
	n := len(old)
	item := old[n-1]
	h.ids = old[:n-1]
	return item
}

type stringMinHeap []string

func (h stringMinHeap) Len() int           { return len(h) }
func (h stringMinHeap) Less(i, j int) bool { return h[i] < h[j] }
func (h stringMinHeap) Swap(i, j int)      { h[i], h[j] = h[j], h[i] }
func (h *stringMinHeap) Push(x any)        { *h = append(*h, x.(string)) }
func (h *stringMinHeap) Pop() any {
	old := *h
	n := len(old)
	item := old[n-1]
	*h = old[:n-1]
	return item
}

func orderBranches(branches []Branch) ([]Branch, error) {
	byID := make(map[string]Branch, len(branches))
	children := make(map[string][]string, len(branches))
	indegree := make(map[string]int, len(branches))
	for _, branch := range branches {
		if _, exists := byID[branch.ID]; exists {
			return nil, fmt.Errorf("duplicate branch id %s", branch.ID)
		}
		byID[branch.ID] = branch
		indegree[branch.ID] = 0
	}
	for _, branch := range branches {
		if branch.ParentBranchID == nil {
			continue
		}
		if _, exists := byID[*branch.ParentBranchID]; !exists {
			return nil, fmt.Errorf("branch %s references missing parent %s", branch.ID, *branch.ParentBranchID)
		}
		children[*branch.ParentBranchID] = append(children[*branch.ParentBranchID], branch.ID)
		indegree[branch.ID]++
	}

	ready := &branchHeap{ids: make([]string, 0, len(branches)), byID: byID}
	for branchID, degree := range indegree {
		if degree == 0 {
			ready.ids = append(ready.ids, branchID)
		}
	}
	heap.Init(ready)

	ordered := make([]Branch, 0, len(branches))
	for ready.Len() > 0 {
		branchID := heap.Pop(ready).(string)
		ordered = append(ordered, byID[branchID])

		for _, childID := range children[branchID] {
			indegree[childID]--
			if indegree[childID] == 0 {
				heap.Push(ready, childID)
			}
		}
	}
	if len(ordered) != len(branches) {
		return nil, fmt.Errorf("branch parent references form a cycle")
	}
	return ordered, nil
}

func orderEvents(events []Event) ([]Event, error) {
	byID := make(map[string]Event, len(events))
	children := make(map[string][]string, len(events))
	indegree := make(map[string]int, len(events))
	for _, event := range events {
		if _, exists := byID[event.ID]; exists {
			return nil, fmt.Errorf("duplicate event id %s", event.ID)
		}
		byID[event.ID] = event
		indegree[event.ID] = 0
	}
	for _, event := range events {
		if event.PredecessorID == nil {
			continue
		}
		if _, exists := byID[*event.PredecessorID]; !exists {
			return nil, fmt.Errorf("event %s references missing predecessor %s", event.ID, *event.PredecessorID)
		}
		children[*event.PredecessorID] = append(children[*event.PredecessorID], event.ID)
		indegree[event.ID]++
	}

	ready := &stringMinHeap{}
	for eventID, degree := range indegree {
		if degree == 0 {
			*ready = append(*ready, eventID)
		}
	}
	heap.Init(ready)

	ordered := make([]Event, 0, len(events))
	for ready.Len() > 0 {
		eventID := heap.Pop(ready).(string)
		ordered = append(ordered, byID[eventID])
		for _, childID := range children[eventID] {
			indegree[childID]--
			if indegree[childID] == 0 {
				heap.Push(ready, childID)
			}
		}
	}
	if len(ordered) != len(events) {
		return nil, fmt.Errorf("event predecessors form a cycle")
	}
	return ordered, nil
}

func computeEventIntervals(roots []string, children map[string][]string, capacity int) (map[string]int, map[string]int) {
	tin := make(map[string]int, capacity)
	tout := make(map[string]int, capacity)
	type frame struct {
		id    string
		child int
	}
	stack := make([]frame, 0, 64)
	timer := 0
	for _, root := range roots {
		timer++
		tin[root] = timer
		stack = append(stack, frame{id: root, child: 0})
		for len(stack) > 0 {
			top := &stack[len(stack)-1]
			list := children[top.id]
			if top.child < len(list) {
				nextID := list[top.child]
				top.child++
				timer++
				tin[nextID] = timer
				stack = append(stack, frame{id: nextID, child: 0})
				continue
			}
			tout[top.id] = timer
			stack = stack[:len(stack)-1]
		}
	}
	return tin, tout
}

func archiveEventVisibleInterval(ancestorID, descendantID string, tin, tout map[string]int) bool {
	ancIn, okAnc := tin[ancestorID]
	descIn, okDesc := tin[descendantID]
	if !okAnc || !okDesc {
		return false
	}
	return ancIn <= descIn && tout[descendantID] <= tout[ancestorID]
}
