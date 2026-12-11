package app

type Branch struct {
	ID          string  `json:"id"`
	BookID      string  `json:"bookId"`
	Name        string  `json:"name"`
	HeadEventID *string `json:"headEventId"`
	Baseline    bool    `json:"baseline"`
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
	Branch Branch  `json:"branch"`
	Events []Event `json:"events"`
}

type EventInput struct {
	Title       string   `json:"title"`
	Body        string   `json:"body"`
	DisplayTime string   `json:"displayTime,omitempty"`
	Sources     []Source `json:"sources"`
}

type AppendInput struct {
	OperationID    string     `json:"operationId"`
	ExpectedHeadID *string    `json:"expectedHeadId"`
	Event          EventInput `json:"event"`
}

type AppendResult struct {
	Event       Event  `json:"event"`
	HeadEventID string `json:"headEventId"`
}
