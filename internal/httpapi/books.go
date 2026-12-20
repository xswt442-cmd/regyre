package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log"
	"mime"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/xswt442-cmd/regyre/internal/app"
)

func booksAPI(service *app.Service, hosted bool, checkOwner func(*http.Request) (bool, error)) http.Handler {
	owner := func(r *http.Request) (bool, error) {
		if !hosted {
			return true, nil
		}
		if checkOwner == nil {
			return false, nil
		}
		return checkOwner(r)
	}
	requireOwner := func(next http.HandlerFunc) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			if app.IsPublicRead(r.Context()) {
				writeJSON(w, http.StatusUnauthorized, errorBody{Code: "unauthorized", Error: "owner session required"})
				return
			}
			next(w, r)
		}
	}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/books", func(w http.ResponseWriter, r *http.Request) {
		books, err := service.ListBooks(r.Context())
		writeResult(w, http.StatusOK, struct {
			Books []app.Book `json:"books"`
		}{Books: books}, err)
	})
	mux.HandleFunc("POST /api/books", requireOwner(func(w http.ResponseWriter, r *http.Request) {
		var input struct {
			Title       string `json:"title"`
			Description string `json:"description"`
		}
		if !decode(w, r, &input) {
			return
		}
		book, err := service.CreateBook(r.Context(), input.Title, input.Description)
		writeResult(w, http.StatusCreated, book, err)
	}))
	mux.HandleFunc("GET /api/books/{book}", func(w http.ResponseWriter, r *http.Request) {
		book, err := service.GetBook(r.Context(), r.PathValue("book"))
		writeResult(w, http.StatusOK, book, err)
	})
	mux.HandleFunc("GET /api/books/{book}/graph", func(w http.ResponseWriter, r *http.Request) {
		graph, err := service.ReadGraph(r.Context(), r.PathValue("book"))
		writeResult(w, http.StatusOK, graph, err)
	})
	mux.HandleFunc("GET /api/books/{book}/branches", func(w http.ResponseWriter, r *http.Request) {
		branches, err := service.ListBranches(r.Context(), r.PathValue("book"))
		writeResult(w, http.StatusOK, struct {
			Branches []app.Branch `json:"branches"`
		}{Branches: branches}, err)
	})
	mux.HandleFunc("GET /api/books/{book}/branches/{branch}", func(w http.ResponseWriter, r *http.Request) {
		history, err := service.ReadBranch(r.Context(), r.PathValue("book"), r.PathValue("branch"))
		writeResult(w, http.StatusOK, history, err)
	})
	mux.HandleFunc("PATCH /api/books/{book}", requireOwner(updateBook(service)))
	mux.HandleFunc("DELETE /api/books/{book}", requireOwner(deleteBook(service)))
	mux.HandleFunc("PATCH /api/books/{book}/branches/{branch}", requireOwner(updateBranch(service)))
	mux.HandleFunc("DELETE /api/books/{book}/branches/{branch}", requireOwner(deleteBranch(service)))
	mux.HandleFunc("PATCH /api/books/{book}/branches/{branch}/events/{event}", requireOwner(updateEvent(service)))
	mux.HandleFunc("POST /api/books/{book}/branches/{branch}/events", requireOwner(appendEvents(service)))
	mux.HandleFunc("POST /api/books/{book}/branches/{branch}/forks", requireOwner(forkBranch(service)))
	mux.HandleFunc("GET /api/books/{book}/branches/{branch}/context", func(w http.ResponseWriter, r *http.Request) {
		input, ok := parseContextInput(w, r)
		if !ok {
			return
		}
		result, err := service.ReadContext(r.Context(), r.PathValue("book"), r.PathValue("branch"), input)
		writeResult(w, http.StatusOK, result, err)
	})
	mux.HandleFunc("GET /api/books/{book}/export", requireOwner(exportBook(service)))
	mux.HandleFunc("POST /api/books/import", requireOwner(importBook(service)))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		timeout := 5 * time.Second
		if r.URL.Path == "/api/books/import" || strings.HasSuffix(r.URL.Path, "/export") {
			timeout = 60 * time.Second
		}
		setConnectionDeadlines(w, timeout)
		ctx, cancel := context.WithTimeout(r.Context(), timeout)
		defer cancel()
		r = r.WithContext(ctx)
		isOwner, err := owner(r)
		if err != nil {
			log.Printf("verify owner session: %v", err)
			writeJSON(w, http.StatusServiceUnavailable, errorBody{Code: "unavailable", Error: "service unavailable"})
			return
		}
		if !isOwner {
			r = r.WithContext(app.PublicRead(ctx))
			if r.Method != http.MethodGet && r.Method != http.MethodHead {
				writeJSON(w, http.StatusUnauthorized, errorBody{Code: "unauthorized", Error: "owner session required"})
				return
			}
		}
		mux.ServeHTTP(w, r)
	})
}

func forkBranch(service *app.Service) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Name             string `json:"name"`
			Hypothesis       string `json:"hypothesis"`
			EventID          string `json:"eventId"`
			ExpectedRevision *int64 `json:"expectedRevision,omitempty"`
		}
		if !decode(w, r, &body) {
			return
		}
		input := app.ForkInput{
			Name:       body.Name,
			Hypothesis: body.Hypothesis,
			EventID:    body.EventID,
		}
		if body.ExpectedRevision != nil {
			if *body.ExpectedRevision < 1 {
				writeJSON(w, http.StatusBadRequest, errorBody{Code: "invalid", Error: "expectedRevision must be a positive integer"})
				return
			}
			input.ExpectedRevision = *body.ExpectedRevision
		}
		branch, err := service.Fork(r.Context(), r.PathValue("book"), r.PathValue("branch"), input)
		writeResult(w, http.StatusCreated, branch, err)
	}
}

func parseContextInput(w http.ResponseWriter, r *http.Request) (app.ContextInput, bool) {
	query := r.URL.Query()
	input := app.ContextInput{
		AfterEventID: query.Get("afterEventId"),
		EventID:      query.Get("eventId"),
	}
	if query.Has("expectedRevision") {
		expectedRevision, err := strconv.ParseInt(query.Get("expectedRevision"), 10, 64)
		if err != nil || expectedRevision < 1 {
			writeJSON(w, http.StatusBadRequest, errorBody{Code: "invalid", Error: "expectedRevision must be a positive integer"})
			return app.ContextInput{}, false
		}
		input.ExpectedRevision = expectedRevision
	}
	if query.Has("snapshotHeadId") {
		head := query.Get("snapshotHeadId")
		input.SnapshotHeadID = &head
	}
	if query.Has("limit") {
		limit, err := strconv.Atoi(query.Get("limit"))
		if err != nil || limit <= 0 {
			writeJSON(w, http.StatusBadRequest, errorBody{Code: "invalid", Error: "limit must be a positive integer"})
			return app.ContextInput{}, false
		}
		input.Limit = limit
	}
	return input, true
}

func appendEvents(service *app.Service) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var request struct {
			ExpectedRevision int64             `json:"expectedRevision"`
			OperationID      string            `json:"operationId"`
			ExpectedHead     json.RawMessage   `json:"expectedHeadId"`
			Event            *app.EventInput   `json:"event"`
			Events           []app.BatchEvent  `json:"events"`
			Causality        []app.CausalInput `json:"causality"`
		}
		if !decode(w, r, &request) {
			return
		}
		var expectedHeadID *string
		if len(request.ExpectedHead) == 0 || json.Unmarshal(request.ExpectedHead, &expectedHeadID) != nil {
			writeJSON(w, http.StatusBadRequest, errorBody{Code: "invalid", Error: "expectedHeadId must be a string or null"})
			return
		}
		bookID, branchID := r.PathValue("book"), r.PathValue("branch")
		switch {
		case request.Event != nil && request.Events == nil && len(request.Causality) == 0:
			result, err := service.Append(r.Context(), bookID, branchID, app.AppendInput{
				ExpectedRevision: request.ExpectedRevision,
				OperationID:      request.OperationID,
				ExpectedHeadID:   expectedHeadID,
				Event:            *request.Event,
			})
			writeResult(w, http.StatusCreated, result, err)
		case request.Event == nil && request.Events != nil:
			result, err := service.AppendBatch(r.Context(), bookID, branchID, app.BatchInput{
				ExpectedRevision: request.ExpectedRevision,
				OperationID:      request.OperationID,
				ExpectedHeadID:   expectedHeadID,
				Events:           request.Events,
				Causality:        request.Causality,
			})
			writeResult(w, http.StatusCreated, result, err)
		default:
			writeJSON(w, http.StatusBadRequest, errorBody{Code: "invalid", Error: "supply one event or an events batch with optional causality"})
		}
	}
}

func decode(w http.ResponseWriter, r *http.Request, value any) bool {
	return decodeJSON(w, r, value, 1<<20)
}

func decodeArchive(w http.ResponseWriter, r *http.Request, value any) bool {
	return decodeJSON(w, r, value, 64<<20)
}

func decodeJSON(w http.ResponseWriter, r *http.Request, value any, maxBytes int64) bool {
	mediaType, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || mediaType != "application/json" {
		writeJSON(w, http.StatusUnsupportedMediaType, errorBody{Code: "invalid", Error: "expected application/json"})
		return false
	}
	r.Body = http.MaxBytesReader(w, r.Body, maxBytes)
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(value); err != nil {
		var maxBytesErr *http.MaxBytesError
		if errors.As(err, &maxBytesErr) {
			writeJSON(w, http.StatusRequestEntityTooLarge, errorBody{Code: "payload_too_large", Error: "request body exceeds size limit"})
			return false
		}
		writeJSON(w, http.StatusBadRequest, errorBody{Code: "invalid", Error: "invalid JSON request"})
		return false
	}
	var trailing json.RawMessage
	if err := decoder.Decode(&trailing); err != io.EOF {
		var maxBytesErr *http.MaxBytesError
		if errors.As(err, &maxBytesErr) {
			writeJSON(w, http.StatusRequestEntityTooLarge, errorBody{Code: "payload_too_large", Error: "request body exceeds size limit"})
			return false
		}
		writeJSON(w, http.StatusBadRequest, errorBody{Code: "invalid", Error: "invalid JSON request"})
		return false
	}
	return true
}

type errorBody struct {
	Code  string `json:"code"`
	Error string `json:"error"`
}

func writeResult(w http.ResponseWriter, status int, result any, err error) {
	var conflict *app.ConflictError
	switch {
	case err == nil:
		writeJSON(w, status, result)
	case errors.Is(err, app.ErrInvalid):
		writeJSON(w, http.StatusBadRequest, errorBody{Code: "invalid", Error: err.Error()})
	case errors.Is(err, app.ErrUnauthorized):
		writeJSON(w, http.StatusUnauthorized, errorBody{Code: "unauthorized", Error: err.Error()})
	case errors.Is(err, app.ErrNotFound):
		writeJSON(w, http.StatusNotFound, errorBody{Code: "not_found", Error: "record not found"})
	case errors.Is(err, app.ErrOutsideHistory):
		writeJSON(w, http.StatusUnprocessableEntity, errorBody{Code: "outside_history", Error: err.Error()})
	case errors.As(err, &conflict):
		writeJSON(w, http.StatusConflict, struct {
			errorBody
			CurrentRevision      int64   `json:"currentRevision"`
			CurrentChangeVersion int64   `json:"currentChangeVersion,omitempty"`
			CurrentHeadID        *string `json:"currentHeadId"`
		}{errorBody{Code: "conflict", Error: err.Error()}, conflict.CurrentRevision, conflict.CurrentChangeVersion, conflict.CurrentHeadID})
	default:
		log.Print(err)
		writeJSON(w, http.StatusServiceUnavailable, errorBody{Code: "unavailable", Error: "service unavailable"})
	}
}
