package app

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"sort"
	"strings"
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
	if err := validateUUID("bookId", bookID); err != nil {
		return BookArchive{}, err
	}

	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{
		Isolation: sql.LevelRepeatableRead,
		ReadOnly:  true,
	})
	if err != nil {
		return BookArchive{}, fmt.Errorf("begin export book: %w", err)
	}
	defer tx.Rollback()

	archive := BookArchive{
		FormatVersion: BookArchiveFormatVersion,
		Branches:      make([]Branch, 0),
		Events:        make([]Event, 0),
		CausalEdges:   make([]CausalEdge, 0),
	}
	err = tx.QueryRowContext(ctx, `
		SELECT
			book.id,
			book.title,
			book.description,
			book.baseline_branch_id,
			'private'
		FROM books AS book
		WHERE book.id = $1
	`, bookID).Scan(
		&archive.Book.ID,
		&archive.Book.Title,
		&archive.Book.Description,
		&archive.Book.BaselineBranchID,
		&archive.Book.Visibility,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return BookArchive{}, ErrNotFound
	}
	if err != nil {
		return BookArchive{}, fmt.Errorf("read archive book: %w", err)
	}

	archive.Branches, err = listBookBranches(ctx, tx, bookID)
	if err != nil {
		return BookArchive{}, err
	}
	archive.Branches, err = orderBranches(archive.Branches)
	if err != nil {
		return BookArchive{}, fmt.Errorf("order archive branches: %w", err)
	}
	archive.Events, err = readBookEvents(ctx, tx, bookID)
	if err != nil {
		return BookArchive{}, err
	}
	archive.Events, err = orderEvents(archive.Events)
	if err != nil {
		return BookArchive{}, fmt.Errorf("order archive events: %w", err)
	}
	archive.CausalEdges, err = readBookCausality(ctx, tx, bookID)
	if err != nil {
		return BookArchive{}, err
	}

	if err := tx.Commit(); err != nil {
		return BookArchive{}, fmt.Errorf("commit export book: %w", err)
	}
	return archive, nil
}

func (s *Service) ImportBook(ctx context.Context, input BookArchive) (Book, error) {
	archive, err := normalizeBookArchive(input)
	if err != nil {
		return Book{}, err
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Book{}, fmt.Errorf("begin import book: %w", err)
	}
	defer tx.Rollback()

	ids, err := generateArchiveUUIDs(ctx, tx, 1+len(archive.Branches)+len(archive.Events))
	if err != nil {
		return Book{}, err
	}
	bookID := ids[0]
	branchIDs := make(map[string]string, len(archive.Branches))
	eventIDs := make(map[string]string, len(archive.Events))

	nextID := 1
	for _, branch := range archive.Branches {
		branchIDs[branch.ID] = ids[nextID]
		nextID++
	}
	for _, event := range archive.Events {
		eventIDs[event.ID] = ids[nextID]
		nextID++
	}

	// Visibility migrations define private as the database default. Import never
	// copies the source visibility into durable state.
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO books (id, title, description, baseline_branch_id)
		VALUES ($1, $2, $3, $4)
	`, bookID, archive.Book.Title, archive.Book.Description, branchIDs[archive.Book.BaselineBranchID]); err != nil {
		return Book{}, fmt.Errorf("insert imported book: %w", err)
	}

	branchByID := make(map[string]Branch, len(archive.Branches))
	for _, branch := range archive.Branches {
		branchByID[branch.ID] = branch
	}
	for _, branch := range archive.Branches {
		var parentBranchID, forkEventID, headEventID any
		if branch.ParentBranchID != nil {
			parentBranchID = branchIDs[*branch.ParentBranchID]
		}
		if branch.ForkEventID != nil {
			forkEventID = eventIDs[*branch.ForkEventID]
		}
		if branch.HeadEventID != nil {
			headEventID = eventIDs[*branch.HeadEventID]
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO branches (
				id,
				book_id,
				name,
				head_event_id,
				baseline,
				parent_branch_id,
				fork_event_id,
				hypothesis
			)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
		`,
			branchIDs[branch.ID],
			bookID,
			branch.Name,
			headEventID,
			branch.Baseline,
			parentBranchID,
			forkEventID,
			branch.Hypothesis,
		); err != nil {
			return Book{}, fmt.Errorf("insert imported branch %q: %w", branch.Name, err)
		}
	}

	for _, event := range archive.Events {
		var predecessorID any
		if event.PredecessorID != nil {
			predecessorID = eventIDs[*event.PredecessorID]
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO events (
				id,
				branch_id,
				predecessor_id,
				title,
				body,
				display_time,
				event_kind
			)
			VALUES ($1, $2, $3, $4, $5, NULLIF($6, ''), $7)
		`,
			eventIDs[event.ID],
			branchIDs[event.BranchID],
			predecessorID,
			event.Title,
			event.Body,
			event.DisplayTime,
			event.Kind,
		); err != nil {
			return Book{}, fmt.Errorf("insert imported event %q: %w", event.Title, err)
		}
		for position, source := range event.Sources {
			if _, err := tx.ExecContext(ctx, `
				INSERT INTO event_sources (event_id, position, label, url)
				VALUES ($1, $2, $3, NULLIF($4, ''))
			`, eventIDs[event.ID], position, source.Label, source.URL); err != nil {
				return Book{}, fmt.Errorf("insert imported source for %q: %w", event.Title, err)
			}
		}
	}

	for _, edge := range archive.CausalEdges {
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO causal_edges (source_event_id, target_event_id, explanation)
			VALUES ($1, $2, $3)
		`, eventIDs[edge.SourceEventID], eventIDs[edge.TargetEventID], edge.Explanation); err != nil {
			return Book{}, fmt.Errorf("insert imported causal edge: %w", err)
		}
	}

	book, err := loadBookRecord(ctx, tx, bookID)
	if err != nil {
		return Book{}, err
	}
	if err := tx.Commit(); err != nil {
		return Book{}, fmt.Errorf("commit import book: %w", err)
	}
	return book, nil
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
	if input.Events == nil {
		return BookArchive{}, fmt.Errorf("%w: events array is required", ErrInvalid)
	}
	if input.CausalEdges == nil {
		return BookArchive{}, fmt.Errorf("%w: causalEdges array is required", ErrInvalid)
	}

	branches := make([]Branch, len(input.Branches))
	branchIndexes := make(map[string]int, len(input.Branches))
	baselineBranches := make([]string, 0, 1)
	for index, branch := range input.Branches {
		branch.ID, err = canonicalUUID(strings.TrimSpace(branch.ID))
		if err != nil {
			return BookArchive{}, fmt.Errorf("%w: branch id must be a UUID", ErrInvalid)
		}
		if _, exists := branchIndexes[branch.ID]; exists {
			return BookArchive{}, fmt.Errorf("%w: duplicate branch id %s", ErrInvalid, branch.ID)
		}
		branch.BookID, err = canonicalUUID(strings.TrimSpace(branch.BookID))
		if err != nil || branch.BookID != bookID {
			return BookArchive{}, fmt.Errorf("%w: branch %s has an invalid bookId", ErrInvalid, branch.ID)
		}
		branch.Name = strings.TrimSpace(branch.Name)
		if branch.Name == "" {
			return BookArchive{}, fmt.Errorf("%w: branch name is required", ErrInvalid)
		}
		branch.Hypothesis = strings.TrimSpace(branch.Hypothesis)
		branch.HeadEventID, err = normalizeArchiveOptionalUUID("headEventId", branch.HeadEventID)
		if err != nil {
			return BookArchive{}, err
		}
		branch.ParentBranchID, err = normalizeArchiveOptionalUUID("parentBranchId", branch.ParentBranchID)
		if err != nil {
			return BookArchive{}, err
		}
		branch.ForkEventID, err = normalizeArchiveOptionalUUID("forkEventId", branch.ForkEventID)
		if err != nil {
			return BookArchive{}, err
		}

		if branch.Baseline {
			if branch.ParentBranchID != nil || branch.ForkEventID != nil || branch.Hypothesis != "" {
				return BookArchive{}, fmt.Errorf(
					"%w: baseline branch %s cannot have a parent, fork event, or hypothesis",
					ErrInvalid,
					branch.ID,
				)
			}
			baselineBranches = append(baselineBranches, branch.ID)
		} else if branch.ParentBranchID == nil || branch.ForkEventID == nil || branch.Hypothesis == "" {
			return BookArchive{}, fmt.Errorf(
				"%w: child branch %s requires parentBranchId, forkEventId, and hypothesis",
				ErrInvalid,
				branch.ID,
			)
		}

		branchIndexes[branch.ID] = index
		branches[index] = branch
	}
	if len(baselineBranches) != 1 || baselineBranches[0] != baselineBranchID {
		return BookArchive{}, fmt.Errorf("%w: baselineBranchId must identify the only baseline branch", ErrInvalid)
	}
	orderedBranches, err := orderBranches(branches)
	if err != nil {
		return BookArchive{}, fmt.Errorf("%w: invalid branch topology: %v", ErrInvalid, err)
	}

	events := make([]Event, len(input.Events))
	eventIndexes := make(map[string]int, len(input.Events))
	for index, event := range input.Events {
		event.ID, err = canonicalUUID(strings.TrimSpace(event.ID))
		if err != nil {
			return BookArchive{}, fmt.Errorf("%w: event id must be a UUID", ErrInvalid)
		}
		if _, exists := eventIndexes[event.ID]; exists {
			return BookArchive{}, fmt.Errorf("%w: duplicate event id %s", ErrInvalid, event.ID)
		}
		event.BranchID, err = canonicalUUID(strings.TrimSpace(event.BranchID))
		if err != nil {
			return BookArchive{}, fmt.Errorf("%w: event %s branchId must be a UUID", ErrInvalid, event.ID)
		}
		branchIndex, exists := branchIndexes[event.BranchID]
		if !exists {
			return BookArchive{}, fmt.Errorf("%w: event %s references a missing branch", ErrInvalid, event.ID)
		}
		event.PredecessorID, err = normalizeArchiveOptionalUUID("predecessorId", event.PredecessorID)
		if err != nil {
			return BookArchive{}, err
		}
		if event.Sources == nil {
			return BookArchive{}, fmt.Errorf("%w: event %s sources array is required", ErrInvalid, event.ID)
		}
		normalizedEvent, err := normalizeEventInput(EventInput{
			Title:       event.Title,
			Body:        event.Body,
			DisplayTime: event.DisplayTime,
			Sources:     event.Sources,
		})
		if err != nil {
			return BookArchive{}, fmt.Errorf("event %s: %w", event.ID, err)
		}
		event.Title = normalizedEvent.Title
		event.Body = normalizedEvent.Body
		event.DisplayTime = normalizedEvent.DisplayTime
		event.Sources = normalizedEvent.Sources
		event.Kind = strings.TrimSpace(event.Kind)
		if event.Kind != "baseline" && event.Kind != "speculation" {
			return BookArchive{}, fmt.Errorf("%w: event %s has an invalid kind", ErrInvalid, event.ID)
		}
		if branches[branchIndex].Baseline != (event.Kind == "baseline") {
			return BookArchive{}, fmt.Errorf(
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
				return BookArchive{}, fmt.Errorf("%w: event %s cannot precede itself", ErrInvalid, event.ID)
			}
			if _, exists := eventIndexes[*event.PredecessorID]; !exists {
				return BookArchive{}, fmt.Errorf(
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
		return BookArchive{}, fmt.Errorf("%w: invalid predecessor topology: %v", ErrInvalid, err)
	}

	ownedEvents := make(map[string][]string, len(branches))
	for _, event := range events {
		ownedEvents[event.BranchID] = append(ownedEvents[event.BranchID], event.ID)
	}
	for _, branch := range branches {
		for _, eventID := range ownedEvents[branch.ID] {
			predecessorID := predecessors[eventID]
			if branch.Baseline {
				if predecessorID != nil && events[eventIndexes[*predecessorID]].BranchID != branch.ID {
					return BookArchive{}, fmt.Errorf(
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
				return BookArchive{}, fmt.Errorf(
					"%w: child event %s must follow its fork event or another event on the same branch",
					ErrInvalid,
					eventID,
				)
			}
		}

		if branch.HeadEventID == nil {
			if !branch.Baseline || len(ownedEvents[branch.ID]) > 0 {
				return BookArchive{}, fmt.Errorf(
					"%w: branch %s has no valid headEventId",
					ErrInvalid,
					branch.ID,
				)
			}
			continue
		}
		if _, exists := eventIndexes[*branch.HeadEventID]; !exists {
			return BookArchive{}, fmt.Errorf("%w: branch %s head event is missing", ErrInvalid, branch.ID)
		}
		headEvent := events[eventIndexes[*branch.HeadEventID]]
		if branch.Baseline {
			if headEvent.BranchID != branch.ID {
				return BookArchive{}, fmt.Errorf(
					"%w: baseline branch %s head must be its own event",
					ErrInvalid,
					branch.ID,
				)
			}
		} else {
			if headEvent.ID != *branch.ForkEventID && headEvent.BranchID != branch.ID {
				return BookArchive{}, fmt.Errorf(
					"%w: child branch %s head is outside its history",
					ErrInvalid,
					branch.ID,
				)
			}
			if !archiveEventVisible(*branch.ForkEventID, headEvent.ID, predecessors) {
				return BookArchive{}, fmt.Errorf(
					"%w: child branch %s head does not include its fork event",
					ErrInvalid,
					branch.ID,
				)
			}
		}
		for _, eventID := range ownedEvents[branch.ID] {
			if !archiveEventVisible(eventID, headEvent.ID, predecessors) {
				return BookArchive{}, fmt.Errorf(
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
			return BookArchive{}, fmt.Errorf("%w: branch %s fork event is missing", ErrInvalid, branch.ID)
		}
		parent := branches[branchIndexes[*branch.ParentBranchID]]
		if parent.HeadEventID == nil ||
			!archiveEventVisible(*branch.ForkEventID, *parent.HeadEventID, predecessors) {
			return BookArchive{}, fmt.Errorf(
				"%w: branch %s fork event is not visible on its parent branch",
				ErrInvalid,
				branch.ID,
			)
		}
	}

	edges := make([]CausalEdge, len(input.CausalEdges))
	seenEdges := make(map[string]struct{}, len(input.CausalEdges))
	for index, edge := range input.CausalEdges {
		edge.SourceEventID, err = canonicalUUID(strings.TrimSpace(edge.SourceEventID))
		if err != nil {
			return BookArchive{}, fmt.Errorf("%w: causal source id must be a UUID", ErrInvalid)
		}
		edge.TargetEventID, err = canonicalUUID(strings.TrimSpace(edge.TargetEventID))
		if err != nil {
			return BookArchive{}, fmt.Errorf("%w: causal target id must be a UUID", ErrInvalid)
		}
		if edge.SourceEventID == edge.TargetEventID {
			return BookArchive{}, fmt.Errorf("%w: causal edge cannot reference the same event twice", ErrInvalid)
		}
		sourceIndex, sourceExists := eventIndexes[edge.SourceEventID]
		targetIndex, targetExists := eventIndexes[edge.TargetEventID]
		if !sourceExists || !targetExists {
			return BookArchive{}, fmt.Errorf("%w: causal edge references a missing event", ErrInvalid)
		}
		edge.Explanation = strings.TrimSpace(edge.Explanation)
		if edge.Explanation == "" {
			return BookArchive{}, fmt.Errorf("%w: causal explanation is required", ErrInvalid)
		}
		identity := edge.SourceEventID + "\x00" + edge.TargetEventID
		if _, exists := seenEdges[identity]; exists {
			return BookArchive{}, fmt.Errorf("%w: duplicate causal edge", ErrInvalid)
		}
		seenEdges[identity] = struct{}{}
		targetPredecessorID := events[targetIndex].PredecessorID
		if targetPredecessorID == nil ||
			!archiveEventVisible(events[sourceIndex].ID, *targetPredecessorID, predecessors) {
			return BookArchive{}, fmt.Errorf(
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

	ready := make([]string, 0, len(branches))
	for branchID, degree := range indegree {
		if degree == 0 {
			ready = append(ready, branchID)
		}
	}
	sort.Slice(ready, func(left, right int) bool {
		leftBranch := byID[ready[left]]
		rightBranch := byID[ready[right]]
		if leftBranch.Baseline != rightBranch.Baseline {
			return leftBranch.Baseline
		}
		if leftBranch.Name != rightBranch.Name {
			return leftBranch.Name < rightBranch.Name
		}
		return leftBranch.ID < rightBranch.ID
	})

	ordered := make([]Branch, 0, len(branches))
	for len(ready) > 0 {
		branchID := ready[0]
		ready = ready[1:]
		ordered = append(ordered, byID[branchID])

		for _, childID := range children[branchID] {
			indegree[childID]--
			if indegree[childID] == 0 {
				ready = append(ready, childID)
			}
		}
		sort.Slice(ready, func(left, right int) bool {
			leftBranch := byID[ready[left]]
			rightBranch := byID[ready[right]]
			if leftBranch.Name != rightBranch.Name {
				return leftBranch.Name < rightBranch.Name
			}
			return leftBranch.ID < rightBranch.ID
		})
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

	ready := make([]string, 0, len(events))
	for eventID, degree := range indegree {
		if degree == 0 {
			ready = append(ready, eventID)
		}
	}
	sort.Strings(ready)

	ordered := make([]Event, 0, len(events))
	for len(ready) > 0 {
		eventID := ready[0]
		ready = ready[1:]
		ordered = append(ordered, byID[eventID])
		for _, childID := range children[eventID] {
			indegree[childID]--
			if indegree[childID] == 0 {
				ready = append(ready, childID)
			}
		}
		sort.Strings(ready)
	}
	if len(ordered) != len(events) {
		return nil, fmt.Errorf("event predecessors form a cycle")
	}
	return ordered, nil
}

func archiveEventVisible(ancestorID, descendantID string, predecessors map[string]*string) bool {
	for currentID := descendantID; currentID != ""; {
		if currentID == ancestorID {
			return true
		}
		predecessorID := predecessors[currentID]
		if predecessorID == nil {
			return false
		}
		currentID = *predecessorID
	}
	return false
}

func generateArchiveUUIDs(ctx context.Context, tx *sql.Tx, count int) ([]string, error) {
	rows, err := tx.QueryContext(ctx, `
		SELECT gen_random_uuid()::text
		FROM generate_series(1, $1)
	`, count)
	if err != nil {
		return nil, fmt.Errorf("generate import IDs: %w", err)
	}
	defer rows.Close()

	ids := make([]string, 0, count)
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, fmt.Errorf("read import ID: %w", err)
		}
		ids = append(ids, id)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("generate import IDs: %w", err)
	}
	if len(ids) != count {
		return nil, fmt.Errorf("generate import IDs: got %d IDs, want %d", len(ids), count)
	}
	return ids, nil
}

func (archive BookArchive) Markdown() string {
	var output strings.Builder
	fmt.Fprintf(&output, "# %s\n\n", archive.Book.Title)
	if archive.Book.Description != "" {
		fmt.Fprintf(&output, "%s\n\n", archive.Book.Description)
	}
	fmt.Fprintf(&output, "## 史书信息\n\n")
	fmt.Fprintf(&output, "- 格式版本：`%s`\n", archive.FormatVersion)
	fmt.Fprintf(&output, "- 史书 ID：`%s`\n", archive.Book.ID)
	fmt.Fprintf(&output, "- 可见性：`%s`\n", archive.Book.Visibility)
	fmt.Fprintf(&output, "- 基线分支 ID：`%s`\n\n", archive.Book.BaselineBranchID)

	branchByID := make(map[string]Branch, len(archive.Branches))
	eventByID := make(map[string]Event, len(archive.Events))
	for _, branch := range archive.Branches {
		branchByID[branch.ID] = branch
	}
	for _, event := range archive.Events {
		eventByID[event.ID] = event
	}

	for _, branch := range archive.Branches {
		if !branch.Baseline {
			continue
		}
		writeArchiveBranch(&output, branch, branchByID, eventByID, archive.Events)
	}
	for _, branch := range archive.Branches {
		if branch.Baseline {
			continue
		}
		writeArchiveBranch(&output, branch, branchByID, eventByID, archive.Events)
	}

	output.WriteString("## 显式因果\n\n")
	if len(archive.CausalEdges) == 0 {
		output.WriteString("_无显式因果边。_\n\n")
	} else {
		for _, edge := range archive.CausalEdges {
			source := eventByID[edge.SourceEventID]
			target := eventByID[edge.TargetEventID]
			fmt.Fprintf(
				&output,
				"- **%s** (`%s`) → **%s** (`%s`)：%s\n",
				source.Title,
				source.ID,
				target.Title,
				target.ID,
				edge.Explanation,
			)
		}
		output.WriteString("\n")
	}

	output.WriteString("## 资料来源\n\n")
	wroteSources := false
	for _, event := range archive.Events {
		if len(event.Sources) == 0 {
			continue
		}
		wroteSources = true
		fmt.Fprintf(&output, "### %s\n\n", event.Title)
		for _, source := range event.Sources {
			if source.URL == "" {
				fmt.Fprintf(&output, "- %s\n", source.Label)
			} else {
				fmt.Fprintf(&output, "- [%s](%s)\n", source.Label, source.URL)
			}
		}
		output.WriteString("\n")
	}
	if !wroteSources {
		output.WriteString("_无资料来源。_\n")
	}
	return output.String()
}

func writeArchiveBranch(
	output *strings.Builder,
	branch Branch,
	branchByID map[string]Branch,
	eventByID map[string]Event,
	events []Event,
) {
	if branch.Baseline {
		fmt.Fprintf(output, "## 基线分支：%s\n\n", branch.Name)
	} else {
		fmt.Fprintf(output, "## 子分支：%s\n\n", branch.Name)
		fmt.Fprintf(output, "- 父分支：%s\n", branchByID[*branch.ParentBranchID].Name)
		forkEvent := eventByID[*branch.ForkEventID]
		fmt.Fprintf(output, "- 分叉事件：%s (`%s`)\n", forkEvent.Title, forkEvent.ID)
		fmt.Fprintf(output, "- 假设：%s\n", branch.Hypothesis)
	}
	fmt.Fprintf(output, "- 分支 ID：`%s`\n", branch.ID)
	if branch.HeadEventID == nil {
		output.WriteString("- 末尾事件：无\n\n")
	} else {
		headEvent := eventByID[*branch.HeadEventID]
		fmt.Fprintf(output, "- 末尾事件：%s (`%s`)\n\n", headEvent.Title, headEvent.ID)
	}

	wroteEvent := false
	for _, event := range events {
		if event.BranchID != branch.ID {
			continue
		}
		wroteEvent = true
		fmt.Fprintf(output, "### %s\n\n", event.Title)
		fmt.Fprintf(output, "- 事件 ID：`%s`\n", event.ID)
		fmt.Fprintf(output, "- 类型：`%s`\n", event.Kind)
		if event.DisplayTime != "" {
			fmt.Fprintf(output, "- 展示时间：%s\n", event.DisplayTime)
		}
		output.WriteString("\n")
		output.WriteString(event.Body)
		output.WriteString("\n\n")
	}
	if !wroteEvent {
		output.WriteString("_该分支尚无独立事件。_\n\n")
	}
}
