package httpapi

import (
	"io"
	"log"
	"net/http"
	"net/url"

	"github.com/xswt442-cmd/regyre/internal/app"
)

func updateBook(service *app.Service) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var input app.BookEdit
		if !decode(w, r, &input) {
			return
		}
		result, err := service.UpdateBook(r.Context(), r.PathValue("book"), input)
		writeResult(w, http.StatusOK, result, err)
	}
}

func updateBranch(service *app.Service) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var input app.BranchEdit
		if !decode(w, r, &input) {
			return
		}
		result, err := service.UpdateBranch(
			r.Context(),
			r.PathValue("book"),
			r.PathValue("branch"),
			input,
		)
		writeResult(w, http.StatusOK, result, err)
	}
}

func updateEvent(service *app.Service) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var input app.EventEdit
		if !decode(w, r, &input) {
			return
		}
		result, err := service.UpdateEvent(
			r.Context(),
			r.PathValue("book"),
			r.PathValue("branch"),
			r.PathValue("event"),
			input,
		)
		writeResult(w, http.StatusOK, result, err)
	}
}

func deleteBranch(service *app.Service) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var input app.DeleteInput
		if !decode(w, r, &input) {
			return
		}
		result, err := service.DeleteBranch(
			r.Context(),
			r.PathValue("book"),
			r.PathValue("branch"),
			input,
		)
		writeResult(w, http.StatusOK, result, err)
	}
}

func deleteBook(service *app.Service) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var input app.DeleteInput
		if !decode(w, r, &input) {
			return
		}
		result, err := service.DeleteBook(r.Context(), r.PathValue("book"), input)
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

func importBook(service *app.Service) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var archive app.BookArchive
		if !decodeArchive(w, r, &archive) {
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
