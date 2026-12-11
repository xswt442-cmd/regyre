package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log"
	"mime"
	"net/http"
	"time"

	"github.com/xswt442-cmd/regyre/internal/app"
)

func booksAPI(service *app.Service) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/books", func(w http.ResponseWriter, r *http.Request) {
		books, err := service.ListBooks(r.Context())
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
		book, err := service.GetBook(r.Context(), r.PathValue("book"))
		writeResult(w, http.StatusOK, book, err)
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
	mux.HandleFunc("POST /api/books/{book}/branches/{branch}/events", func(w http.ResponseWriter, r *http.Request) {
		var request struct {
			app.AppendInput
			ExpectedHead json.RawMessage `json:"expectedHeadId"`
		}
		if !decode(w, r, &request) {
			return
		}
		if len(request.ExpectedHead) == 0 || json.Unmarshal(request.ExpectedHead, &request.ExpectedHeadID) != nil {
			writeJSON(w, http.StatusBadRequest, errorBody{Code: "invalid", Error: "expectedHeadId must be a string or null"})
			return
		}
		result, err := service.Append(r.Context(), r.PathValue("book"), r.PathValue("branch"), request.AppendInput)
		writeResult(w, http.StatusCreated, result, err)
	})
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
		defer cancel()
		mux.ServeHTTP(w, r.WithContext(ctx))
	})
}

func decode(w http.ResponseWriter, r *http.Request, value any) bool {
	mediaType, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || mediaType != "application/json" {
		writeJSON(w, http.StatusUnsupportedMediaType, errorBody{Code: "invalid", Error: "expected application/json"})
		return false
	}
	r.Body = http.MaxBytesReader(w, r.Body, 1<<20)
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
	case errors.As(err, &conflict):
		writeJSON(w, http.StatusConflict, struct {
			errorBody
			CurrentHeadID *string `json:"currentHeadId"`
		}{errorBody{Code: "conflict", Error: err.Error()}, conflict.CurrentHeadID})
	default:
		log.Print(err)
		writeJSON(w, http.StatusServiceUnavailable, errorBody{Code: "unavailable", Error: "service unavailable"})
	}
}
