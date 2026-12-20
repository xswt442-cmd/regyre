package httpapi

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	_ "github.com/jackc/pgx/v5/stdlib"
	"github.com/xswt442-cmd/regyre/internal/app"
	"github.com/xswt442-cmd/regyre/internal/store/postgres"
)

func TestP2MaintenanceHTTP(t *testing.T) {
	service, _ := p2TestService(t)
	handler := booksAPI(service, false, nil)
	ctx := context.Background()

	book, err := service.CreateBook(ctx, "Maintenance API", "HTTP adapter coverage")
	if err != nil {
		t.Fatal(err)
	}
	branches, err := service.ListBranches(ctx, book.ID)
	if err != nil {
		t.Fatal(err)
	}
	baseline := branches[0]
	first, err := service.Append(ctx, book.ID, baseline.ID, app.AppendInput{
		ExpectedRevision: book.Revision,
		OperationID:      "http-p2-first",
		Event: app.EventInput{
			Title: "Original event",
			Body:  "Original body",
			Sources: []app.Source{{
				Label: "Archive",
				URL:   "https://example.test/original",
			}},
		},
	})
	if err != nil {
		t.Fatal(err)
	}

	response := p2JSONRequest(t, handler, http.MethodPatch, "/api/books/"+book.ID, app.BookEdit{
		Title:            "Updated book",
		Description:      "Updated description",
		ExpectedRevision: book.Revision,
	})
	requireStatus(t, response, http.StatusOK)
	var bookMutation app.MutationResult
	decodeResponse(t, response, &bookMutation)
	if bookMutation.Revision != 2 || bookMutation.ConfirmationRequired || bookMutation.AffectedBranches == nil {
		t.Fatalf("book mutation = %+v", bookMutation)
	}

	response = p2JSONRequest(t, handler, http.MethodPatch, "/api/books/"+book.ID, app.BookEdit{
		Title:            "Stale update",
		ExpectedRevision: book.Revision,
	})
	requireStatus(t, response, http.StatusConflict)
	var conflict struct {
		Code            string  `json:"code"`
		CurrentRevision int64   `json:"currentRevision"`
		CurrentHeadID   *string `json:"currentHeadId"`
	}
	decodeResponse(t, response, &conflict)
	if conflict.Code != "conflict" || conflict.CurrentRevision != 2 {
		t.Fatalf("book conflict = %+v", conflict)
	}

	response = p2JSONRequest(t, handler, http.MethodPost, "/api/books/"+book.ID+"/branches/"+baseline.ID+"/events", map[string]any{
		"expectedRevision": book.Revision,
		"operationId":      "http-p2-stale-append",
		"expectedHeadId":   first.Event.ID,
		"event": app.EventInput{
			Title: "Stale append",
			Body:  "Must conflict after the book edit",
		},
	})
	requireStatus(t, response, http.StatusConflict)
	decodeResponse(t, response, &conflict)
	if conflict.CurrentRevision != 2 || conflict.CurrentHeadID == nil || *conflict.CurrentHeadID != first.Event.ID {
		t.Fatalf("append conflict = %+v", conflict)
	}

	response = p2Request(
		t,
		handler,
		http.MethodGet,
		"/api/books/"+book.ID+"/branches/"+baseline.ID+"/context?expectedRevision=1",
		nil,
		"",
	)
	requireStatus(t, response, http.StatusConflict)
	decodeResponse(t, response, &conflict)
	if conflict.CurrentRevision != 2 {
		t.Fatalf("context conflict = %+v", conflict)
	}

	response = p2JSONRequest(t, handler, http.MethodPatch, "/api/books/"+book.ID+"/branches/"+baseline.ID, app.BranchEdit{
		Name:             "Renamed baseline",
		ExpectedRevision: 2,
		ExpectedHeadID:   &first.Event.ID,
	})
	requireStatus(t, response, http.StatusOK)
	var branchMutation app.MutationResult
	decodeResponse(t, response, &branchMutation)
	if branchMutation.Revision != 3 || branchMutation.AffectedBranches == nil {
		t.Fatalf("branch mutation = %+v", branchMutation)
	}

	response = p2JSONRequest(
		t,
		handler,
		http.MethodPatch,
		"/api/books/"+book.ID+"/branches/"+baseline.ID+"/events/"+first.Event.ID,
		app.EventEdit{
			Event: app.EventInput{
				Title:       "Revised event",
				Body:        "Revised body",
				DisplayTime: "1840",
				Sources: []app.Source{{
					Label: "Revised archive",
					URL:   "https://example.test/revised",
				}},
			},
			ExpectedRevision: 3,
			ExpectedHeadID:   &first.Event.ID,
		},
	)
	requireStatus(t, response, http.StatusOK)
	var eventMutation app.MutationResult
	decodeResponse(t, response, &eventMutation)
	if eventMutation.Revision != 4 || eventMutation.ConfirmationRequired {
		t.Fatalf("event mutation = %+v", eventMutation)
	}
	history, err := service.ReadBranch(ctx, book.ID, baseline.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(history.Events) != 1 ||
		history.Events[0].ID != first.Event.ID ||
		history.Events[0].Title != "Revised event" ||
		history.Events[0].PredecessorID != nil {
		t.Fatalf("revised history = %+v", history)
	}

	child, err := service.Fork(ctx, book.ID, baseline.ID, app.ForkInput{
		Name:       "HTTP child",
		Hypothesis: "The event changed interpretation",
		EventID:    first.Event.ID,
	})
	if err != nil {
		t.Fatal(err)
	}
	previewInput := app.EventEdit{
		Event: app.EventInput{
			Title: "Shared revision",
			Body:  "This revision affects both branches",
			Sources: []app.Source{{
				Label: "Shared archive",
				URL:   "https://example.test/shared",
			}},
		},
		ExpectedRevision: 4,
		ExpectedHeadID:   &first.Event.ID,
	}
	response = p2JSONRequest(
		t,
		handler,
		http.MethodPatch,
		"/api/books/"+book.ID+"/branches/"+baseline.ID+"/events/"+first.Event.ID,
		previewInput,
	)
	requireStatus(t, response, http.StatusOK)
	var preview app.MutationResult
	decodeResponse(t, response, &preview)
	if !preview.ConfirmationRequired || preview.Revision != 4 || len(preview.AffectedBranches) != 2 {
		t.Fatalf("shared event preview = %+v", preview)
	}

	previewInput.ConfirmedBranchIDs = []string{baseline.ID, child.ID}
	response = p2JSONRequest(
		t,
		handler,
		http.MethodPatch,
		"/api/books/"+book.ID+"/branches/"+baseline.ID+"/events/"+first.Event.ID,
		previewInput,
	)
	requireStatus(t, response, http.StatusOK)
	decodeResponse(t, response, &eventMutation)
	if eventMutation.ConfirmationRequired || eventMutation.Revision != 5 {
		t.Fatalf("confirmed event mutation = %+v", eventMutation)
	}

	grandchild, err := service.Fork(ctx, book.ID, child.ID, app.ForkInput{
		Name:       "HTTP grandchild",
		Hypothesis: "A dependent continuation",
		EventID:    first.Event.ID,
	})
	if err != nil {
		t.Fatal(err)
	}
	response = p2JSONRequest(
		t,
		handler,
		http.MethodDelete,
		"/api/books/"+book.ID+"/branches/"+child.ID,
		app.DeleteInput{
			Confirm:          true,
			ExpectedRevision: 5,
			ExpectedHeadID:   &first.Event.ID,
		},
	)
	requireStatus(t, response, http.StatusConflict)

	response = p2JSONRequest(
		t,
		handler,
		http.MethodDelete,
		"/api/books/"+book.ID+"/branches/"+grandchild.ID,
		app.DeleteInput{
			Confirm:          true,
			ExpectedRevision: 5,
			ExpectedHeadID:   &first.Event.ID,
		},
	)
	requireStatus(t, response, http.StatusOK)
	var deleteMutation app.MutationResult
	decodeResponse(t, response, &deleteMutation)
	if deleteMutation.Revision != 6 || deleteMutation.AffectedBranches == nil {
		t.Fatalf("grandchild deletion = %+v", deleteMutation)
	}

	response = p2JSONRequest(
		t,
		handler,
		http.MethodDelete,
		"/api/books/"+book.ID+"/branches/"+child.ID,
		app.DeleteInput{
			Confirm:          true,
			ExpectedRevision: 6,
			ExpectedHeadID:   &first.Event.ID,
		},
	)
	requireStatus(t, response, http.StatusOK)
	decodeResponse(t, response, &deleteMutation)
	if deleteMutation.Revision != 7 || deleteMutation.AffectedBranches == nil {
		t.Fatalf("branch deletion = %+v", deleteMutation)
	}

	response = p2JSONRequest(
		t,
		handler,
		http.MethodDelete,
		"/api/books/"+book.ID+"/branches/"+baseline.ID,
		app.DeleteInput{
			Confirm:          true,
			ExpectedRevision: 7,
			ExpectedHeadID:   &first.Event.ID,
		},
	)
	requireStatus(t, response, http.StatusBadRequest)

	storedBook, err := service.GetBook(ctx, book.ID)
	if err != nil {
		t.Fatal(err)
	}
	response = p2JSONRequest(t, handler, http.MethodDelete, "/api/books/"+book.ID, app.DeleteInput{
		Confirm:               true,
		ExpectedRevision:      storedBook.Revision,
		ExpectedChangeVersion: storedBook.ChangeVersion,
	})
	requireStatus(t, response, http.StatusOK)
}

func TestP2ArchiveHTTP(t *testing.T) {
	service, _ := p2TestService(t)
	handler := booksAPI(service, false, nil)
	ctx := context.Background()

	book, err := service.CreateBook(ctx, "Archive API", "Round trip through HTTP")
	if err != nil {
		t.Fatal(err)
	}
	branches, err := service.ListBranches(ctx, book.ID)
	if err != nil {
		t.Fatal(err)
	}
	baseline := branches[0]
	first, err := service.Append(ctx, book.ID, baseline.ID, app.AppendInput{
		ExpectedRevision: book.Revision,
		OperationID:      "http-archive-first",
		Event: app.EventInput{
			Title: "Root event",
			Body:  "Root body",
			Sources: []app.Source{{
				Label: "Root source",
				URL:   "https://example.test/root",
			}},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	var second app.AppendResult
	prevHeadID := first.Event.ID
	for index := 1; index <= 7; index++ {
		res, err := service.Append(ctx, book.ID, baseline.ID, app.AppendInput{
			ExpectedRevision: book.Revision,
			OperationID:      fmt.Sprintf("http-archive-large-%d", index),
			ExpectedHeadID:   &prevHeadID,
			Event: app.EventInput{
				Title: fmt.Sprintf("Large event %d", index),
				Body:  strings.Repeat("large archive body ", 9000),
			},
		})
		if err != nil {
			t.Fatal(err)
		}
		second = res
		prevHeadID = res.Event.ID
	}
	child, err := service.Fork(ctx, book.ID, baseline.ID, app.ForkInput{
		Name:       "Archive child",
		Hypothesis: "An alternative continuation",
		EventID:    first.Event.ID,
	})
	if err != nil {
		t.Fatal(err)
	}
	_, err = service.Append(ctx, book.ID, child.ID, app.AppendInput{
		ExpectedRevision: book.Revision,
		OperationID:      "http-archive-child",
		ExpectedHeadID:   &first.Event.ID,
		Event: app.EventInput{
			Title: "Child event",
			Body:  "Child body",
		},
	})
	if err != nil {
		t.Fatal(err)
	}

	response := p2Request(t, handler, http.MethodGet, "/api/books/"+book.ID+"/export?format=json", nil, "")
	requireStatus(t, response, http.StatusOK)
	if contentType := response.Header().Get("Content-Type"); !strings.HasPrefix(contentType, "application/json") {
		t.Fatalf("JSON export Content-Type = %q", contentType)
	}
	if response.Body.Len() <= 1<<20 {
		t.Fatalf("JSON export size = %d, want more than 1 MiB", response.Body.Len())
	}
	archiveJSON := append([]byte(nil), response.Body.Bytes()...)
	var archive app.BookArchive
	decodeResponse(t, response, &archive)
	if archive.FormatVersion != "regyre.book.v1" ||
		archive.Book.ID != book.ID ||
		len(archive.Branches) != 2 ||
		len(archive.Events) != 9 ||
		second.Event.ID == "" {
		t.Fatalf("JSON export = %+v", archive)
	}

	response = p2Request(t, handler, http.MethodGet, "/api/books/"+book.ID+"/export?format=markdown", nil, "")
	requireStatus(t, response, http.StatusOK)
	if contentType := response.Header().Get("Content-Type"); !strings.HasPrefix(contentType, "text/markdown") {
		t.Fatalf("Markdown export Content-Type = %q", contentType)
	}
	markdown := response.Body.String()
	if !strings.Contains(markdown, "Archive API") || !strings.Contains(markdown, "Root event") {
		t.Fatalf("Markdown export = %q", markdown)
	}

	response = p2Request(
		t,
		handler,
		http.MethodPost,
		"/api/books/import",
		bytes.NewReader(archiveJSON),
		"application/json",
	)
	requireStatus(t, response, http.StatusCreated)
	var imported struct {
		Book      app.Book `json:"book"`
		ReaderURL string   `json:"readerUrl"`
	}
	decodeResponse(t, response, &imported)
	if imported.Book.ID == "" ||
		imported.Book.ID == book.ID ||
		imported.Book.BaselineBranchID == "" ||
		imported.ReaderURL != bookReaderURL(imported.Book) {
		t.Fatalf("import response = %+v", imported)
	}

	response = p2Request(t, handler, http.MethodGet, "/api/books/"+book.ID+"/export", nil, "")
	requireStatus(t, response, http.StatusBadRequest)
}

func TestP2HostedGatewayReadWriteProtection(t *testing.T) {
	service, db := p2TestService(t)
	ctx := context.Background()
	if _, err := db.ExecContext(ctx, "TRUNCATE TABLE books CASCADE"); err != nil {
		t.Fatal(err)
	}
	book, err := service.CreateBook(ctx, "Gateway P2", "")
	if err != nil {
		t.Fatal(err)
	}

	gateway := testGateway()
	mcpHandler := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	})
	handler := Handler(service, db.PingContext, nil, mcpHandler, gateway)
	login := hostedRequest(
		handler,
		http.MethodPost,
		"/api/session",
		`{"email":"owner@example.test","password":"synthetic-owner-password"}`,
	)
	requireStatus(t, login, http.StatusNoContent)
	cookies := login.Result().Cookies()
	if len(cookies) != 1 {
		t.Fatalf("login cookies = %d", len(cookies))
	}
	cookie := cookies[0].Name + "=" + cookies[0].Value

	response := hostedRequestWithCookie(
		handler,
		http.MethodGet,
		"/api/books/"+book.ID+"/export?format=json",
		"",
		cookie,
	)
	requireStatus(t, response, http.StatusOK)

	response = hostedRequestWithOrigin(
		handler,
		http.MethodPatch,
		"/api/books/"+book.ID,
		`{"title":"Missing origin","description":"","expectedRevision":1}`,
		cookie,
		"",
	)
	requireStatus(t, response, http.StatusForbidden)

	response = hostedRequestWithOrigin(
		handler,
		http.MethodPatch,
		"/api/books/"+book.ID,
		`{"title":"Wrong origin","description":"","expectedRevision":1}`,
		cookie,
		"https://attacker.example.test",
	)
	requireStatus(t, response, http.StatusForbidden)

	response = hostedRequestWithOrigin(
		handler,
		http.MethodPatch,
		"/api/books/"+book.ID,
		`{"title":"Owner update","description":"","expectedRevision":1}`,
		cookie,
		gateway.PublicOrigin,
	)
	requireStatus(t, response, http.StatusOK)

	response = hostedRequestWithCookie(handler, http.MethodGet, "/api/books", "", "")
	requireStatus(t, response, http.StatusOK)
	var anonList struct {
		Books []app.Book `json:"books"`
	}
	decodeResponse(t, response, &anonList)
	if len(anonList.Books) != 0 {
		t.Fatalf("anonymous list before publish = %+v, want empty", anonList.Books)
	}

	// Private book deep link returns 404 to anonymous visitor.
	response = hostedRequestWithCookie(handler, http.MethodGet, "/api/books/"+book.ID, "", "")
	requireStatus(t, response, http.StatusNotFound)
	response = hostedRequestWithCookie(handler, http.MethodGet, "/api/books/"+book.ID+"/graph", "", "")
	requireStatus(t, response, http.StatusNotFound)

	// Publish book as owner.
	response = hostedRequestWithOrigin(
		handler,
		http.MethodPatch,
		"/api/books/"+book.ID,
		`{"title":"Owner update","description":"","visibility":"public","expectedRevision":2}`,
		cookie,
		gateway.PublicOrigin,
	)
	requireStatus(t, response, http.StatusOK)

	// Anonymous visitor now sees the public book and can read graph/context, but cannot export or mutate.
	response = hostedRequestWithCookie(handler, http.MethodGet, "/api/books", "", "")
	requireStatus(t, response, http.StatusOK)
	decodeResponse(t, response, &anonList)
	if len(anonList.Books) != 1 || anonList.Books[0].ID != book.ID || anonList.Books[0].Visibility != "public" {
		t.Fatalf("anonymous public list = %+v", anonList.Books)
	}
	response = hostedRequestWithCookie(handler, http.MethodGet, "/api/books/"+book.ID+"/graph", "", "")
	requireStatus(t, response, http.StatusOK)
	response = hostedRequestWithCookie(handler, http.MethodGet, "/api/books/"+book.ID+"/export?format=json", "", "")
	requireStatus(t, response, http.StatusUnauthorized)
	response = hostedRequestWithOrigin(handler, http.MethodPost, "/api/books", `{"title":"Anon","description":""}`, "", gateway.PublicOrigin)
	requireStatus(t, response, http.StatusUnauthorized)

	// Unpublish book; anonymous deep link returns 404 again.
	response = hostedRequestWithOrigin(
		handler,
		http.MethodPatch,
		"/api/books/"+book.ID,
		`{"title":"Owner update","description":"","visibility":"private","expectedRevision":3}`,
		cookie,
		gateway.PublicOrigin,
	)
	requireStatus(t, response, http.StatusOK)
	response = hostedRequestWithCookie(handler, http.MethodGet, "/api/books/"+book.ID, "", "")
	requireStatus(t, response, http.StatusNotFound)
}

func TestP4HostedAnonymousVisibilityBoundary(t *testing.T) {
	service, db := p2TestService(t)
	ctx := context.Background()
	book, err := service.CreateBook(ctx, "P4 visibility boundary", "")
	if err != nil {
		t.Fatal(err)
	}
	branches, err := service.ListBranches(ctx, book.ID)
	if err != nil {
		t.Fatal(err)
	}
	baseline := branches[0]
	appended, err := service.Append(ctx, book.ID, baseline.ID, app.AppendInput{
		ExpectedRevision: book.Revision,
		OperationID:      "p4-visibility-boundary",
		Event: app.EventInput{
			Title: "Private event",
			Body:  "Visible only after explicit publication.",
		},
	})
	if err != nil {
		t.Fatal(err)
	}

	gateway := testGateway()
	mcpHandler := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	})
	handler := Handler(service, db.PingContext, nil, mcpHandler, gateway)
	login := hostedRequest(
		handler,
		http.MethodPost,
		"/api/session",
		`{"email":"owner@example.test","password":"synthetic-owner-password"}`,
	)
	requireStatus(t, login, http.StatusNoContent)
	cookies := login.Result().Cookies()
	if len(cookies) != 1 {
		t.Fatalf("login cookies = %d, want 1", len(cookies))
	}
	ownerCookie := cookies[0].Name + "=" + cookies[0].Value

	readPaths := []string{
		"/api/books/" + book.ID,
		"/api/books/" + book.ID + "/graph",
		"/api/books/" + book.ID + "/branches",
		"/api/books/" + book.ID + "/branches/" + baseline.ID,
		"/api/books/" + book.ID + "/branches/" + baseline.ID + "/context",
	}
	requireAnonymousReadStatus := func(want int) {
		t.Helper()
		for _, path := range readPaths {
			t.Run(http.StatusText(want)+" "+path, func(t *testing.T) {
				response := hostedRequestWithCookie(handler, http.MethodGet, path, "", "")
				requireStatus(t, response, want)
			})
		}
	}
	requireAnonymousReadStatus(http.StatusNotFound)

	privateBook := hostedRequestWithCookie(handler, http.MethodGet, "/api/books/"+book.ID, "", "")
	missingBook := hostedRequestWithCookie(
		handler,
		http.MethodGet,
		"/api/books/00000000-0000-0000-0000-000000000001",
		"",
		"",
	)
	if privateBook.Code != missingBook.Code || privateBook.Body.String() != missingBook.Body.String() {
		t.Fatalf(
			"private response differs from missing response: private=%d %q missing=%d %q",
			privateBook.Code,
			privateBook.Body.String(),
			missingBook.Code,
			missingBook.Body.String(),
		)
	}

	response := hostedRequestWithCookie(handler, http.MethodGet, "/api/books", "", "")
	requireStatus(t, response, http.StatusOK)
	var anonymousList struct {
		Books []app.Book `json:"books"`
	}
	decodeResponse(t, response, &anonymousList)
	if anonymousList.Books == nil {
		t.Fatal("anonymous private-only list is null, want an array")
	}
	for _, listed := range anonymousList.Books {
		if listed.ID == book.ID || listed.Visibility != "public" {
			t.Fatalf("anonymous list leaked private book: %+v", anonymousList.Books)
		}
	}

	response = hostedRequestWithCookie(handler, http.MethodGet, "/api/books", "", ownerCookie)
	requireStatus(t, response, http.StatusOK)
	var ownerList struct {
		Books []app.Book `json:"books"`
	}
	decodeResponse(t, response, &ownerList)
	if !containsBook(ownerList.Books, book.ID) {
		t.Fatalf("owner private list = %+v", ownerList.Books)
	}
	for _, path := range readPaths {
		response := hostedRequestWithCookie(handler, http.MethodGet, path, "", ownerCookie)
		requireStatus(t, response, http.StatusOK)
	}

	response = hostedRequestWithOrigin(
		handler,
		http.MethodPatch,
		"/api/books/"+book.ID,
		`{"title":"P4 visibility boundary","description":"","visibility":"public","expectedRevision":1}`,
		ownerCookie,
		gateway.PublicOrigin,
	)
	requireStatus(t, response, http.StatusOK)

	requireAnonymousReadStatus(http.StatusOK)
	response = hostedRequestWithCookie(handler, http.MethodGet, "/api/books", "", "")
	requireStatus(t, response, http.StatusOK)
	decodeResponse(t, response, &anonymousList)
	if !containsBook(anonymousList.Books, book.ID) {
		t.Fatalf("anonymous public list = %+v", anonymousList.Books)
	}
	for _, listed := range anonymousList.Books {
		if listed.Visibility != "public" {
			t.Fatalf("anonymous list contains a non-public book: %+v", anonymousList.Books)
		}
	}

	writes := []struct {
		method string
		path   string
	}{
		{http.MethodPost, "/api/books"},
		{http.MethodPatch, "/api/books/" + book.ID},
		{http.MethodDelete, "/api/books/" + book.ID},
		{http.MethodPatch, "/api/books/" + book.ID + "/branches/" + baseline.ID},
		{http.MethodDelete, "/api/books/" + book.ID + "/branches/" + baseline.ID},
		{
			http.MethodPatch,
			"/api/books/" + book.ID + "/branches/" + baseline.ID + "/events/" + appended.Event.ID,
		},
		{http.MethodPost, "/api/books/" + book.ID + "/branches/" + baseline.ID + "/events"},
		{http.MethodPost, "/api/books/" + book.ID + "/branches/" + baseline.ID + "/forks"},
		{http.MethodPost, "/api/books/import"},
	}
	for _, write := range writes {
		t.Run("anonymous write "+write.method+" "+write.path, func(t *testing.T) {
			response := hostedRequestWithOrigin(
				handler,
				write.method,
				write.path,
				`{}`,
				"",
				gateway.PublicOrigin,
			)
			requireStatus(t, response, http.StatusUnauthorized)
		})
	}
	response = hostedRequestWithCookie(
		handler,
		http.MethodGet,
		"/api/books/"+book.ID+"/export?format=json",
		"",
		"",
	)
	requireStatus(t, response, http.StatusUnauthorized)

	response = hostedRequestWithOrigin(
		handler,
		http.MethodPatch,
		"/api/books/"+book.ID,
		`{"title":"P4 visibility boundary","description":"","visibility":"private","expectedRevision":2}`,
		ownerCookie,
		gateway.PublicOrigin,
	)
	requireStatus(t, response, http.StatusOK)

	requireAnonymousReadStatus(http.StatusNotFound)
	response = hostedRequestWithCookie(handler, http.MethodGet, "/api/books", "", "")
	requireStatus(t, response, http.StatusOK)
	decodeResponse(t, response, &anonymousList)
	if anonymousList.Books == nil {
		t.Fatal("anonymous list after revocation is null, want an array")
	}
	if containsBook(anonymousList.Books, book.ID) {
		t.Fatalf("anonymous list retained revoked book: %+v", anonymousList.Books)
	}
	for _, listed := range anonymousList.Books {
		if listed.Visibility != "public" {
			t.Fatalf("anonymous list contains a non-public book: %+v", anonymousList.Books)
		}
	}
	for _, path := range readPaths {
		response := hostedRequestWithCookie(handler, http.MethodGet, path, "", ownerCookie)
		requireStatus(t, response, http.StatusOK)
	}
}

func containsBook(books []app.Book, id string) bool {
	for _, book := range books {
		if book.ID == id {
			return true
		}
	}
	return false
}

func p2TestService(t *testing.T) (*app.Service, *sql.DB) {
	t.Helper()
	dsn := os.Getenv("REGYRE_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("REGYRE_TEST_DATABASE_URL is not set")
	}
	db, err := sql.Open("pgx", dsn)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := db.Close(); err != nil {
			t.Errorf("close database: %v", err)
		}
	})
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	if err := postgres.Migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	return app.New(postgres.NewStore(db)), db
}

func p2JSONRequest(
	t *testing.T,
	handler http.Handler,
	method, path string,
	body any,
) *httptest.ResponseRecorder {
	t.Helper()
	data, err := json.Marshal(body)
	if err != nil {
		t.Fatal(err)
	}
	return p2Request(t, handler, method, path, bytes.NewReader(data), "application/json")
}

func p2Request(
	t *testing.T,
	handler http.Handler,
	method, path string,
	body io.Reader,
	contentType string,
) *httptest.ResponseRecorder {
	t.Helper()
	request := httptest.NewRequest(method, "http://127.0.0.1:8080"+path, body)
	if contentType != "" {
		request.Header.Set("Content-Type", contentType)
	}
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	return response
}

func hostedRequestWithOrigin(
	handler http.Handler,
	method, path, body, cookie, origin string,
) *httptest.ResponseRecorder {
	request := httptest.NewRequest(
		method,
		"https://origin.example.test"+path,
		bytes.NewBufferString(body),
	)
	request.Host = "origin.example.test"
	request.Header.Set(gatewaySecretHeader, testGatewaySecret)
	request.Header.Set(gatewayClientHeader, "owner")
	request.Header.Set("Cookie", cookie)
	request.Header.Set("Content-Type", "application/json")
	if origin != "" {
		request.Header.Set("Origin", origin)
	}
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	return response
}

func requireStatus(t *testing.T, response *httptest.ResponseRecorder, want int) {
	t.Helper()
	if response.Code != want {
		t.Fatalf("status = %d, want %d: %s", response.Code, want, response.Body.String())
	}
}

func decodeResponse(t *testing.T, response *httptest.ResponseRecorder, value any) {
	t.Helper()
	if err := json.Unmarshal(response.Body.Bytes(), value); err != nil {
		t.Fatalf("decode response %q: %v", response.Body.String(), err)
	}
}

func TestMaintenanceHTTPRequiredFieldValidation(t *testing.T) {
	service, _ := p2TestService(t)
	handler := booksAPI(service, false, nil)
	ctx := context.Background()

	book, err := service.CreateBook(ctx, "Required fields book", "Initial description")
	if err != nil {
		t.Fatal(err)
	}
	branches, err := service.ListBranches(ctx, book.ID)
	if err != nil {
		t.Fatal(err)
	}
	baseline := branches[0]
	appended, err := service.Append(ctx, book.ID, baseline.ID, app.AppendInput{
		ExpectedRevision: 1,
		OperationID:      "req-op-1",
		ExpectedHeadID:   nil,
		Event: app.EventInput{
			Title:   "First event",
			Body:    "Body",
			Sources: []app.Source{},
		},
	})
	if err != nil {
		t.Fatal(err)
	}

	// Missing description on PATCH book
	resp := p2Request(t, handler, http.MethodPatch, "/api/books/"+book.ID,
		bytes.NewBufferString(`{"title":"Renamed","expectedRevision":1}`), "application/json")
	requireStatus(t, resp, http.StatusBadRequest)

	// Missing hypothesis or expectedHeadId on PATCH branch
	resp = p2Request(t, handler, http.MethodPatch, "/api/books/"+book.ID+"/branches/"+baseline.ID,
		bytes.NewBufferString(`{"name":"Baseline","expectedRevision":1,"expectedHeadId":"`+appended.Event.ID+`"}`), "application/json")
	requireStatus(t, resp, http.StatusBadRequest)
	resp = p2Request(t, handler, http.MethodPatch, "/api/books/"+book.ID+"/branches/"+baseline.ID,
		bytes.NewBufferString(`{"name":"Baseline","hypothesis":"","expectedRevision":1}`), "application/json")
	requireStatus(t, resp, http.StatusBadRequest)

	// Missing sources or expectedHeadId on PATCH event
	resp = p2Request(t, handler, http.MethodPatch, "/api/books/"+book.ID+"/branches/"+baseline.ID+"/events/"+appended.Event.ID,
		bytes.NewBufferString(`{"event":{"title":"T","body":"B"},"expectedRevision":1,"expectedHeadId":"`+appended.Event.ID+`"}`), "application/json")
	requireStatus(t, resp, http.StatusBadRequest)
	resp = p2Request(t, handler, http.MethodPatch, "/api/books/"+book.ID+"/branches/"+baseline.ID+"/events/"+appended.Event.ID,
		bytes.NewBufferString(`{"event":{"title":"T","body":"B","sources":[]},"expectedRevision":1}`), "application/json")
	requireStatus(t, resp, http.StatusBadRequest)

	// Missing expectedHeadId on DELETE branch
	resp = p2Request(t, handler, http.MethodDelete, "/api/books/"+book.ID+"/branches/"+baseline.ID,
		bytes.NewBufferString(`{"confirm":true,"expectedRevision":1}`), "application/json")
	requireStatus(t, resp, http.StatusBadRequest)

	// Missing book.description, events, causalEdges on POST /api/books/import
	resp = p2Request(t, handler, http.MethodPost, "/api/books/import", bytes.NewBufferString(`{
		"formatVersion":"regyre.book.v1",
		"book":{"id":"`+book.ID+`","title":"Empty","baselineBranchId":"`+baseline.ID+`"},
		"branches":[{"id":"`+baseline.ID+`","bookId":"`+book.ID+`","name":"Baseline","headEventId":null,"baseline":true,"parentBranchId":null,"forkEventId":null,"hypothesis":""}]
	}`), "application/json")
	requireStatus(t, resp, http.StatusBadRequest)

	// Missing event.sources on POST /api/books/import
	resp = p2Request(t, handler, http.MethodPost, "/api/books/import", bytes.NewBufferString(`{
		"formatVersion":"regyre.book.v1",
		"book":{"id":"`+book.ID+`","title":"One","description":"","baselineBranchId":"`+baseline.ID+`"},
		"branches":[{"id":"`+baseline.ID+`","bookId":"`+book.ID+`","name":"Baseline","headEventId":"`+appended.Event.ID+`","baseline":true,"parentBranchId":null,"forkEventId":null,"hypothesis":""}],
		"events":[{"id":"`+appended.Event.ID+`","branchId":"`+baseline.ID+`","predecessorId":null,"title":"T","body":"B","kind":"baseline"}],
		"causalEdges":[]
	}`), "application/json")
	requireStatus(t, resp, http.StatusBadRequest)
}

func TestHTTPDeleteBookRejectsStaleChangeVersionAfterAppendAndFork(t *testing.T) {
	service, _ := p2TestService(t)
	handler := booksAPI(service, false, nil)
	ctx := context.Background()

	book, err := service.CreateBook(ctx, "HTTP Delete Guard", "Reject stale whole-book delete")
	if err != nil {
		t.Fatal(err)
	}

	// Missing expectedChangeVersion is rejected with 400.
	resp := p2JSONRequest(t, handler, http.MethodDelete, "/api/books/"+book.ID, app.DeleteInput{
		Confirm:          true,
		ExpectedRevision: book.Revision,
	})
	requireStatus(t, resp, http.StatusBadRequest)

	appended, err := service.Append(ctx, book.ID, book.BaselineBranchID, app.AppendInput{
		ExpectedRevision: book.Revision,
		OperationID:      "http-delete-guard-append",
		ExpectedHeadID:   nil,
		Event: app.EventInput{
			Title:   "Concurrent append",
			Body:    "Bumps changeVersion while revision stays 1.",
			Sources: []app.Source{},
		},
	})
	if err != nil {
		t.Fatal(err)
	}

	// Stale expectedChangeVersion from before append returns 409 even when revision == 1.
	resp = p2JSONRequest(t, handler, http.MethodDelete, "/api/books/"+book.ID, app.DeleteInput{
		Confirm:               true,
		ExpectedRevision:      book.Revision,
		ExpectedChangeVersion: book.ChangeVersion,
	})
	requireStatus(t, resp, http.StatusConflict)

	if _, err := service.Fork(ctx, book.ID, book.BaselineBranchID, app.ForkInput{
		Name:       "Fork guard",
		Hypothesis: "Fork also advances changeVersion.",
		EventID:    appended.Event.ID,
	}); err != nil {
		t.Fatal(err)
	}

	// Stale expectedChangeVersion after fork returns 409.
	resp = p2JSONRequest(t, handler, http.MethodDelete, "/api/books/"+book.ID, app.DeleteInput{
		Confirm:               true,
		ExpectedRevision:      1,
		ExpectedChangeVersion: 2,
	})
	requireStatus(t, resp, http.StatusConflict)

	latestBook, err := service.GetBook(ctx, book.ID)
	if err != nil {
		t.Fatal(err)
	}
	if latestBook.Revision != 1 || latestBook.ChangeVersion != 3 {
		t.Fatalf("latest book versions = (%d, %d), want (1, 3)", latestBook.Revision, latestBook.ChangeVersion)
	}

	resp = p2JSONRequest(t, handler, http.MethodDelete, "/api/books/"+book.ID, app.DeleteInput{
		Confirm:               true,
		ExpectedRevision:      latestBook.Revision,
		ExpectedChangeVersion: latestBook.ChangeVersion,
	})
	requireStatus(t, resp, http.StatusOK)
}
