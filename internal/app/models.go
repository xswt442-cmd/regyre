package app

import "time"

type Branch struct {
	ID             string  `json:"id"`
	BookID         string  `json:"bookId"`
	Name           string  `json:"name"`
	HeadEventID    *string `json:"headEventId"`
	Baseline       bool    `json:"baseline"`
	ParentBranchID *string `json:"parentBranchId"`
	ForkEventID    *string `json:"forkEventId"`
	Hypothesis     string  `json:"hypothesis"`
}

type Source struct {
	Label string `json:"label"`
	URL   string `json:"url,omitempty"`
}

type Event struct {
	ID            string   `json:"id"`
	BranchID      string   `json:"branchId"`
	PredecessorID *string  `json:"predecessorId"`
	Title         string   `json:"title"`
	Body          string   `json:"body"`
	DisplayTime   string   `json:"displayTime,omitempty"`
	Sources       []Source `json:"sources"`
	Kind          string   `json:"kind"`
}

type History struct {
	Revision         int64              `json:"revision"`
	Branch           Branch             `json:"branch"`
	Events           []Event            `json:"events"`
	Causality        []CausalEdge       `json:"causality"`
	ActiveHypotheses []BranchHypothesis `json:"activeHypotheses"`
}

type BranchHypothesis struct {
	BranchID    string `json:"branchId"`
	BranchName  string `json:"branchName"`
	ForkEventID string `json:"forkEventId"`
	Hypothesis  string `json:"hypothesis"`
}

type EventInput struct {
	Title       string   `json:"title"`
	Body        string   `json:"body"`
	DisplayTime string   `json:"displayTime,omitempty"`
	Sources     []Source `json:"sources"`
}

type AppendInput struct {
	ExpectedRevision int64      `json:"expectedRevision,omitempty"`
	OperationID      string     `json:"operationId"`
	ExpectedHeadID   *string    `json:"expectedHeadId"`
	Event            EventInput `json:"event"`
}

type AppendResult struct {
	Event       Event  `json:"event"`
	HeadEventID string `json:"headEventId"`
}

type ForkInput struct {
	Name             string `json:"name"`
	Hypothesis       string `json:"hypothesis"`
	EventID          string `json:"eventId"`
	ExpectedRevision int64  `json:"expectedRevision,omitempty"`
}

type ContextInput struct {
	ExpectedRevision int64   `json:"expectedRevision,omitempty"`
	SnapshotHeadID   *string `json:"snapshotHeadId,omitempty"`
	AfterEventID     string  `json:"afterEventId,omitempty"`
	EventID          string  `json:"eventId,omitempty"`
	Limit            int     `json:"limit,omitempty"`
}

type ContextBook struct {
	ID               string    `json:"id"`
	Title            string    `json:"title"`
	Description      string    `json:"description"`
	Visibility       string    `json:"visibility"`
	UpdatedAt        time.Time `json:"updatedAt"`
	BaselineBranchID string    `json:"baselineBranchId"`
	ChangeVersion    int64     `json:"changeVersion"`
}

type BranchContext struct {
	Revision         int64              `json:"revision"`
	Book             ContextBook        `json:"book"`
	Branch           Branch             `json:"branch"`
	Lineage          []Branch           `json:"lineage"`
	ActiveHypotheses []BranchHypothesis `json:"activeHypotheses"`
	SnapshotHeadID   *string            `json:"snapshotHeadId"`
	Events           []Event            `json:"events"`
	Causality        []CausalEdge       `json:"causality"`
	NextAfterEventID *string            `json:"nextAfterEventId"`
	SelectedEvent    *Event             `json:"selectedEvent,omitempty"`
}

type BatchInput struct {
	ExpectedRevision int64         `json:"expectedRevision,omitempty"`
	OperationID      string        `json:"operationId"`
	ExpectedHeadID   *string       `json:"expectedHeadId"`
	Events           []BatchEvent  `json:"events"`
	Causality        []CausalInput `json:"causality,omitempty"`
}

type BatchEvent struct {
	Key string `json:"key"`
	EventInput
}

type EventRef struct {
	EventID string `json:"eventId,omitempty"`
	Key     string `json:"key,omitempty"`
}

type CausalInput struct {
	Source      EventRef `json:"source"`
	TargetKey   string   `json:"targetKey"`
	Explanation string   `json:"explanation"`
}

type CausalEdge struct {
	SourceEventID string `json:"sourceEventId"`
	TargetEventID string `json:"targetEventId"`
	Explanation   string `json:"explanation"`
}

type BatchResult struct {
	Events      []Event           `json:"events"`
	EventIDs    map[string]string `json:"eventIds"`
	HeadEventID string            `json:"headEventId"`
	Causality   []CausalEdge      `json:"causality"`
}
