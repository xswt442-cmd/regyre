package storeutil

import (
	"database/sql"
	"sort"

	"github.com/xswt442-cmd/regyre/internal/app"
)

// Scanner matches sql.Row and sql.Rows Scan methods.
type Scanner interface {
	Scan(dest ...any) error
}

// NullableString converts a sql.NullString into an optional string pointer.
func NullableString(value sql.NullString) *string {
	if !value.Valid {
		return nil
	}
	s := value.String
	return &s
}

// SortBranches orders baseline branches first, then by name, then by ID.
func SortBranches(branches []app.Branch) {
	sort.Slice(branches, func(i, j int) bool {
		if branches[i].Baseline != branches[j].Baseline {
			return branches[i].Baseline
		}
		if branches[i].Name != branches[j].Name {
			return branches[i].Name < branches[j].Name
		}
		return branches[i].ID < branches[j].ID
	})
}

// SortCausalEdges orders causal edges deterministically by source then target ID.
func SortCausalEdges(edges []app.CausalEdge) {
	sort.Slice(edges, func(i, j int) bool {
		if edges[i].SourceEventID != edges[j].SourceEventID {
			return edges[i].SourceEventID < edges[j].SourceEventID
		}
		return edges[i].TargetEventID < edges[j].TargetEventID
	})
}

// ScanEventBase scans the base event columns (without sources) into an app.Event.
func ScanEventBase(scanner Scanner) (app.Event, error) {
	var event app.Event
	var predecessorID, displayTime sql.NullString
	if err := scanner.Scan(
		&event.ID,
		&event.BranchID,
		&predecessorID,
		&event.Title,
		&event.Body,
		&displayTime,
		&event.Kind,
	); err != nil {
		return app.Event{}, err
	}
	event.PredecessorID = NullableString(predecessorID)
	event.DisplayTime = displayTime.String
	event.Sources = make([]app.Source, 0)
	return event, nil
}

// ScanCausalEdge scans source_event_id, target_event_id, and explanation into an app.CausalEdge.
func ScanCausalEdge(scanner Scanner) (app.CausalEdge, error) {
	var edge app.CausalEdge
	if err := scanner.Scan(&edge.SourceEventID, &edge.TargetEventID, &edge.Explanation); err != nil {
		return app.CausalEdge{}, err
	}
	return edge, nil
}
