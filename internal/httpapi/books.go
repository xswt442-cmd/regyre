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

func booksAPI(service *app.Service, hosted bool, isOwner func(*http.Request) bool) http.Handler {
	owner := func(r *http.Request) bool {
		return !hosted || (isOwner != nil && isOwner(r))
	}
	requirePublicBook := func(w http.ResponseWriter, r *http.Request) bool {
		if owner(r) {
			return true
		}
		book, err := service.GetBook(r.Context(), r.PathValue("book"))
		if err != nil {
			writeResult(w, http.StatusOK, nil, err)
			return false
		}
		if book.Visibility != "public" {
			writeJSON(w, http.StatusNotFound, errorBody{Code: "not_found", Error: "record not found"})
			return false
		}
		return true
	}

	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/books", func(w http.ResponseWriter, r *http.Request) {
		books, err := service.ListBooks(r.Context())
		if err == nil && !owner(r) {
			publicBooks := make([]app.Book, 0)
			for _, book := range books {
				if book.Visibility == "public" {
					publicBooks = append(publicBooks, book)
				}
			}
			books = publicBooks
		}
		writeResult(w, http.StatusOK, struct {
			Books []app.Book `json:"books"`
		}{Books: books}, err)
	})
	mux.HandleFunc("POST /api/books", func(w http.ResponseWriter, r *http.Request) {
		var input struct {
			Title       string `json:"title"`
			Description string `json:"description"`
		}
		if !decode(w, r, &input) {
			return
		}
		book, err := service.CreateBook(r.Context(), input.Title, input.Description)
		writeResult(w, http.StatusCreated, book, err)
	})
	mux.HandleFunc("GET /api/books/{book}", func(w http.ResponseWriter, r *http.Request) {
		if !requirePublicBook(w, r) {
			return
		}
		book, err := service.GetBook(r.Context(), r.PathValue("book"))
		writeResult(w, http.StatusOK, book, err)
	})
	mux.HandleFunc("GET /api/books/{book}/graph", func(w http.ResponseWriter, r *http.Request) {
		if !requirePublicBook(w, r) {
			return
		}
		graph, err := service.ReadGraph(r.Context(), r.PathValue("book"))
		writeResult(w, http.StatusOK, graph, err)
	})
	mux.HandleFunc("GET /api/books/{book}/branches", func(w http.ResponseWriter, r *http.Request) {
		if !requirePublicBook(w, r) {
			return
		}
		branches, err := service.ListBranches(r.Context(), r.PathValue("book"))
		writeResult(w, http.StatusOK, struct {
			Branches []app.Branch `json:"branches"`
		}{Branches: branches}, err)
	})
	mux.HandleFunc("GET /api/books/{book}/branches/{branch}", func(w http.ResponseWriter, r *http.Request) {
		if !requirePublicBook(w, r) {
			return
		}
		history, err := service.ReadBranch(r.Context(), r.PathValue("book"), r.PathValue("branch"))
		writeResult(w, http.StatusOK, history, err)
	})
	mux.HandleFunc("PATCH /api/books/{book}", updateBook(service))
	mux.HandleFunc("DELETE /api/books/{book}", deleteBook(service))
	mux.HandleFunc("PATCH /api/books/{book}/branches/{branch}", updateBranch(service))
	mux.HandleFunc("DELETE /api/books/{book}/branches/{branch}", deleteBranch(service))
	mux.HandleFunc("PATCH /api/books/{book}/branches/{branch}/events/{event}", updateEvent(service))
	mux.HandleFunc("POST /api/books/{book}/branches/{branch}/events", appendEvents(service))
	mux.HandleFunc("POST /api/books/{book}/branches/{branch}/forks", forkBranch(service))
	mux.HandleFunc("GET /api/books/{book}/branches/{branch}/context", func(w http.ResponseWriter, r *http.Request) {
		if !requirePublicBook(w, r) {
			return
		}
		readContext(service)(w, r)
	})
	mux.HandleFunc("GET /api/books/{book}/export", exportBook(service))
	mux.HandleFunc("POST /api/books/import", importBook(service))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
		defer cancel()
		r = r.WithContext(ctx)
		if !owner(r) {
			if (r.Method != http.MethodGet && r.Method != http.MethodHead) || strings.HasSuffix(r.URL.Path, "/export") {
				writeJSON(w, http.StatusUnauthorized, errorBody{Code: "unauthorized", Error: "owner session required"})
				return
			}
		}
		mux.ServeHTTP(w, r)
	})
}

func forkBranch(service *app.Service) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var input app.ForkInput
		if !decode(w, r, &input) {
			return
		}
		branch, err := service.Fork(r.Context(), r.PathValue("book"), r.PathValue("branch"), input)
		writeResult(w, http.StatusCreated, branch, err)
	}
}

func readContext(service *app.Service) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		query := r.URL.Query()
		input := app.ContextInput{
			AfterEventID: query.Get("afterEventId"),
			EventID:      query.Get("eventId"),
		}
		if query.Has("expectedRevision") {
			expectedRevision, err := strconv.ParseInt(query.Get("expectedRevision"), 10, 64)
			if err != nil || expectedRevision < 1 {
				writeJSON(w, http.StatusBadRequest, errorBody{Code: "invalid", Error: "expectedRevision must be a positive integer"})
				return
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
				return
			}
			input.Limit = limit
		}
		result, err := service.ReadContext(r.Context(), r.PathValue("book"), r.PathValue("branch"), input)
		writeResult(w, http.StatusOK, result, err)
	}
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
	if err := decoder.Decode(value); err != nil || decoder.Decode(new(json.RawMessage)) != io.EOF {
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
	case errors.Is(err, app.ErrNotFound):
		writeJSON(w, http.StatusNotFound, errorBody{Code: "not_found", Error: "record not found"})
	case errors.Is(err, app.ErrOutsideHistory):
		writeJSON(w, http.StatusUnprocessableEntity, errorBody{Code: "outside_history", Error: err.Error()})
	case errors.As(err, &conflict):
		writeJSON(w, http.StatusConflict, struct {
			errorBody
			CurrentRevision int64   `json:"currentRevision"`
			CurrentHeadID   *string `json:"currentHeadId"`
		}{errorBody{Code: "conflict", Error: err.Error()}, conflict.CurrentRevision, conflict.CurrentHeadID})
	default:
		log.Print(err)
		writeJSON(w, http.StatusServiceUnavailable, errorBody{Code: "unavailable", Error: "service unavailable"})
	}
}
