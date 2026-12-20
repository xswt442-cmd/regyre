package httpapi

import (
	"encoding/json"
	"io"
	"log"
	"net/http"
	"net/url"

	"github.com/xswt442-cmd/regyre/internal/app"
)

func updateBook(service *app.Service) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var request struct {
			Title            *string `json:"title"`
			Description      *string `json:"description"`
			Visibility       string  `json:"visibility,omitempty"`
			ExpectedRevision int64   `json:"expectedRevision"`
		}
		if !decode(w, r, &request) {
			return
		}
		if request.Title == nil || request.Description == nil {
			writeJSON(w, http.StatusBadRequest, errorBody{Code: "invalid", Error: "title and description are required"})
			return
		}
		result, err := service.UpdateBook(r.Context(), r.PathValue("book"), app.BookEdit{
			Title:            *request.Title,
			Description:      *request.Description,
			Visibility:       request.Visibility,
			ExpectedRevision: request.ExpectedRevision,
		})
		writeResult(w, http.StatusOK, result, err)
	}
}

func updateBranch(service *app.Service) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var request struct {
			Name             *string         `json:"name"`
			Hypothesis       *string         `json:"hypothesis"`
			ExpectedRevision int64           `json:"expectedRevision"`
			ExpectedHead     json.RawMessage `json:"expectedHeadId"`
		}
		if !decode(w, r, &request) {
			return
		}
		if request.Name == nil || request.Hypothesis == nil {
			writeJSON(w, http.StatusBadRequest, errorBody{Code: "invalid", Error: "name and hypothesis are required"})
			return
		}
		expectedHeadID, ok := decodeOptionalStringField(request.ExpectedHead)
		if !ok {
			writeJSON(w, http.StatusBadRequest, errorBody{Code: "invalid", Error: "expectedHeadId must be a string or null"})
			return
		}
		result, err := service.UpdateBranch(
			r.Context(),
			r.PathValue("book"),
			r.PathValue("branch"),
			app.BranchEdit{
				Name:             *request.Name,
				Hypothesis:       *request.Hypothesis,
				ExpectedRevision: request.ExpectedRevision,
				ExpectedHeadID:   expectedHeadID,
			},
		)
		writeResult(w, http.StatusOK, result, err)
	}
}

func updateEvent(service *app.Service) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var request struct {
			Event *struct {
				Title       *string      `json:"title"`
				Body        *string      `json:"body"`
				DisplayTime string       `json:"displayTime,omitempty"`
				Sources     []app.Source `json:"sources"`
			} `json:"event"`
			ExpectedRevision   int64           `json:"expectedRevision"`
			ExpectedHead       json.RawMessage `json:"expectedHeadId"`
			ConfirmedBranchIDs []string        `json:"confirmedBranchIds,omitempty"`
		}
		if !decode(w, r, &request) {
			return
		}
		if request.Event == nil || request.Event.Title == nil || request.Event.Body == nil || request.Event.Sources == nil {
			writeJSON(w, http.StatusBadRequest, errorBody{Code: "invalid", Error: "event title, body, and sources are required"})
			return
		}
		expectedHeadID, ok := decodeOptionalStringField(request.ExpectedHead)
		if !ok {
			writeJSON(w, http.StatusBadRequest, errorBody{Code: "invalid", Error: "expectedHeadId must be a string or null"})
			return
		}
		result, err := service.UpdateEvent(
			r.Context(),
			r.PathValue("book"),
			r.PathValue("branch"),
			r.PathValue("event"),
			app.EventEdit{
				Event: app.EventInput{
					Title:       *request.Event.Title,
					Body:        *request.Event.Body,
					DisplayTime: request.Event.DisplayTime,
					Sources:     request.Event.Sources,
				},
				ExpectedRevision:   request.ExpectedRevision,
				ExpectedHeadID:     expectedHeadID,
				ConfirmedBranchIDs: request.ConfirmedBranchIDs,
			},
		)
		writeResult(w, http.StatusOK, result, err)
	}
}

func deleteBranch(service *app.Service) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var request struct {
			Confirm          *bool           `json:"confirm"`
			ExpectedRevision int64           `json:"expectedRevision"`
			ExpectedHead     json.RawMessage `json:"expectedHeadId"`
		}
		if !decode(w, r, &request) {
			return
		}
		if request.Confirm == nil {
			writeJSON(w, http.StatusBadRequest, errorBody{Code: "invalid", Error: "confirm is required"})
			return
		}
		expectedHeadID, ok := decodeOptionalStringField(request.ExpectedHead)
		if !ok {
			writeJSON(w, http.StatusBadRequest, errorBody{Code: "invalid", Error: "expectedHeadId must be a string or null"})
			return
		}
		result, err := service.DeleteBranch(
			r.Context(),
			r.PathValue("book"),
			r.PathValue("branch"),
			app.DeleteInput{
				Confirm:          *request.Confirm,
				ExpectedRevision: request.ExpectedRevision,
				ExpectedHeadID:   expectedHeadID,
			},
		)
		writeResult(w, http.StatusOK, result, err)
	}
}

func deleteBook(service *app.Service) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var request struct {
			Confirm               *bool `json:"confirm"`
			ExpectedRevision      int64 `json:"expectedRevision"`
			ExpectedChangeVersion int64 `json:"expectedChangeVersion"`
		}
		if !decode(w, r, &request) {
			return
		}
		if request.Confirm == nil {
			writeJSON(w, http.StatusBadRequest, errorBody{Code: "invalid", Error: "confirm is required"})
			return
		}
		result, err := service.DeleteBook(r.Context(), r.PathValue("book"), app.DeleteInput{
			Confirm:               *request.Confirm,
			ExpectedRevision:      request.ExpectedRevision,
			ExpectedChangeVersion: request.ExpectedChangeVersion,
		})
		writeResult(w, http.StatusOK, result, err)
	}
}

func exportBook(service *app.Service) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		format := r.URL.Query().Get("format")
		if format != "json" && format != "markdown" {
			writeJSON(w, http.StatusBadRequest, errorBody{
				Code:  "invalid",
				Error: "format must be json or markdown",
			})
			return
		}

		archive, err := service.ExportBook(r.Context(), r.PathValue("book"))
		if err != nil {
			writeResult(w, http.StatusOK, nil, err)
			return
		}
		if format == "json" {
			writeJSON(w, http.StatusOK, archive)
			return
		}

		w.Header().Set("Content-Type", "text/markdown; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(http.StatusOK)
		if _, err := io.WriteString(w, archive.Markdown()); err != nil {
			log.Printf("write Markdown export: %v", err)
		}
	}
}

type archiveRequest struct {
	FormatVersion *string `json:"formatVersion"`
	Book          *struct {
		ID               *string `json:"id"`
		Title            *string `json:"title"`
		Description      string  `json:"description,omitempty"`
		BaselineBranchID *string `json:"baselineBranchId"`
		Visibility       string  `json:"visibility,omitempty"`
	} `json:"book"`
	Branches []struct {
		ID             *string         `json:"id"`
		BookID         *string         `json:"bookId"`
		Name           *string         `json:"name"`
		HeadEventID    json.RawMessage `json:"headEventId"`
		Baseline       *bool           `json:"baseline"`
		ParentBranchID json.RawMessage `json:"parentBranchId"`
		ForkEventID    json.RawMessage `json:"forkEventId"`
		Hypothesis     string          `json:"hypothesis,omitempty"`
	} `json:"branches"`
	Events []struct {
		ID            *string         `json:"id"`
		BranchID      *string         `json:"branchId"`
		PredecessorID json.RawMessage `json:"predecessorId"`
		Title         *string         `json:"title"`
		Body          *string         `json:"body"`
		DisplayTime   string          `json:"displayTime,omitempty"`
		Sources       []struct {
			Label *string `json:"label"`
			URL   string  `json:"url,omitempty"`
		} `json:"sources"`
		Kind *string `json:"kind"`
	} `json:"events"`
	CausalEdges []struct {
		SourceEventID *string `json:"sourceEventId"`
		TargetEventID *string `json:"targetEventId"`
		Explanation   *string `json:"explanation"`
	} `json:"causalEdges"`
}

func importBook(service *app.Service) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var raw archiveRequest
		if !decodeArchive(w, r, &raw) {
			return
		}
		archive, msg := validateArchiveRequest(raw)
		if msg != "" {
			writeJSON(w, http.StatusBadRequest, errorBody{Code: "invalid", Error: msg})
			return
		}
		book, err := service.ImportBook(r.Context(), archive)
		if err != nil {
			writeResult(w, http.StatusOK, nil, err)
			return
		}
		writeJSON(w, http.StatusCreated, struct {
			Book      app.Book `json:"book"`
			ReaderURL string   `json:"readerUrl"`
		}{
			Book:      book,
			ReaderURL: bookReaderURL(book),
		})
	}
}

func decodeOptionalStringField(raw json.RawMessage) (*string, bool) {
	if len(raw) == 0 {
		return nil, false
	}
	var value *string
	if json.Unmarshal(raw, &value) != nil {
		return nil, false
	}
	return value, true
}

func validateArchiveRequest(raw archiveRequest) (app.BookArchive, string) {
	if raw.FormatVersion == nil || raw.Book == nil || raw.Branches == nil || raw.Events == nil || raw.CausalEdges == nil {
		return app.BookArchive{}, "formatVersion, book, branches, events, and causalEdges are required"
	}
	if raw.Book.ID == nil || raw.Book.Title == nil || raw.Book.BaselineBranchID == nil {
		return app.BookArchive{}, "book id, title, and baselineBranchId are required"
	}

	branches, msg := decodeArchiveBranches(raw.Branches)
	if msg != "" {
		return app.BookArchive{}, msg
	}
	events, msg := decodeArchiveEvents(raw.Events)
	if msg != "" {
		return app.BookArchive{}, msg
	}
	edges, msg := decodeArchiveCausalEdges(raw.CausalEdges)
	if msg != "" {
		return app.BookArchive{}, msg
	}

	return app.BookArchive{
		FormatVersion: *raw.FormatVersion,
		Book: app.ArchiveBook{
			ID:               *raw.Book.ID,
			Title:            *raw.Book.Title,
			Description:      raw.Book.Description,
			BaselineBranchID: *raw.Book.BaselineBranchID,
			Visibility:       raw.Book.Visibility,
		},
		Branches:    branches,
		Events:      events,
		CausalEdges: edges,
	}, ""
}

func decodeArchiveBranches(rawBranches []struct {
	ID             *string         `json:"id"`
	BookID         *string         `json:"bookId"`
	Name           *string         `json:"name"`
	HeadEventID    json.RawMessage `json:"headEventId"`
	Baseline       *bool           `json:"baseline"`
	ParentBranchID json.RawMessage `json:"parentBranchId"`
	ForkEventID    json.RawMessage `json:"forkEventId"`
	Hypothesis     string          `json:"hypothesis,omitempty"`
}) ([]app.Branch, string) {
	branches := make([]app.Branch, len(rawBranches))
	for i, b := range rawBranches {
		if b.ID == nil || b.BookID == nil || b.Name == nil || b.Baseline == nil {
			return nil, "branch id, bookId, name, and baseline are required"
		}
		headEventID, ok := decodeOptionalStringField(b.HeadEventID)
		if !ok {
			return nil, "branch headEventId must be a string or null"
		}
		parentBranchID, ok := decodeOptionalStringField(b.ParentBranchID)
		if !ok {
			return nil, "branch parentBranchId must be a string or null"
		}
		forkEventID, ok := decodeOptionalStringField(b.ForkEventID)
		if !ok {
			return nil, "branch forkEventId must be a string or null"
		}
		branches[i] = app.Branch{
			ID:             *b.ID,
			BookID:         *b.BookID,
			Name:           *b.Name,
			HeadEventID:    headEventID,
			Baseline:       *b.Baseline,
			ParentBranchID: parentBranchID,
			ForkEventID:    forkEventID,
			Hypothesis:     b.Hypothesis,
		}
	}
	return branches, ""
}

func decodeArchiveEvents(rawEvents []struct {
	ID            *string         `json:"id"`
	BranchID      *string         `json:"branchId"`
	PredecessorID json.RawMessage `json:"predecessorId"`
	Title         *string         `json:"title"`
	Body          *string         `json:"body"`
	DisplayTime   string          `json:"displayTime,omitempty"`
	Sources       []struct {
		Label *string `json:"label"`
		URL   string  `json:"url,omitempty"`
	} `json:"sources"`
	Kind *string `json:"kind"`
}) ([]app.Event, string) {
	events := make([]app.Event, len(rawEvents))
	for i, e := range rawEvents {
		if e.ID == nil || e.BranchID == nil || e.Title == nil || e.Body == nil || e.Sources == nil || e.Kind == nil {
			return nil, "event id, branchId, title, body, sources, and kind are required"
		}
		predecessorID, ok := decodeOptionalStringField(e.PredecessorID)
		if !ok {
			return nil, "event predecessorId must be a string or null"
		}
		sources := make([]app.Source, len(e.Sources))
		for j, s := range e.Sources {
			if s.Label == nil {
				return nil, "source label is required"
			}
			sources[j] = app.Source{Label: *s.Label, URL: s.URL}
		}
		events[i] = app.Event{
			ID:            *e.ID,
			BranchID:      *e.BranchID,
			PredecessorID: predecessorID,
			Title:         *e.Title,
			Body:          *e.Body,
			DisplayTime:   e.DisplayTime,
			Sources:       sources,
			Kind:          *e.Kind,
		}
	}
	return events, ""
}

func decodeArchiveCausalEdges(rawEdges []struct {
	SourceEventID *string `json:"sourceEventId"`
	TargetEventID *string `json:"targetEventId"`
	Explanation   *string `json:"explanation"`
}) ([]app.CausalEdge, string) {
	edges := make([]app.CausalEdge, len(rawEdges))
	for i, c := range rawEdges {
		if c.SourceEventID == nil || c.TargetEventID == nil || c.Explanation == nil {
			return nil, "causalEdge sourceEventId, targetEventId, and explanation are required"
		}
		edges[i] = app.CausalEdge{
			SourceEventID: *c.SourceEventID,
			TargetEventID: *c.TargetEventID,
			Explanation:   *c.Explanation,
		}
	}
	return edges, ""
}

func bookReaderURL(book app.Book) string {
	query := url.Values{}
	if book.BaselineBranchID != "" {
		query.Set("branch", book.BaselineBranchID)
	}
	target := "/books/" + url.PathEscape(book.ID)
	if encoded := query.Encode(); encoded != "" {
		target += "?" + encoded
	}
	return target
}
