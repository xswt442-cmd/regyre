package main

import (
	"reflect"
	"testing"

	"github.com/egoist/mygo"
)

func TestClassifyNavigation(t *testing.T) {
	const origin = "http://127.0.0.1:8080"
	tests := []struct {
		name string
		url  string
		want navAction
	}{
		{name: "same origin root", url: "http://127.0.0.1:8080/", want: navAllow},
		{name: "same origin path", url: "http://127.0.0.1:8080/books/1?tab=graph", want: navAllow},
		{name: "same host different port", url: "http://127.0.0.1:9090/", want: navOpenExternal},
		{name: "cross origin https", url: "https://example.com/article", want: navOpenExternal},
		{name: "cross origin http", url: "http://example.com/source", want: navOpenExternal},
		{name: "mailto", url: "mailto:author@example.com", want: navOpenExternal},
		{name: "about blank", url: "about:blank", want: navAllow},
		{name: "about srcdoc", url: "about:srcdoc", want: navBlock},
		{name: "blob", url: "blob:http://127.0.0.1:8080/abc-123", want: navAllow},
		{name: "data", url: "data:text/plain;base64,SGVsbG8=", want: navAllow},
		{name: "javascript", url: "javascript:alert(1)", want: navBlock},
		{name: "file", url: "file:///C:/Windows/System32", want: navBlock},
		{name: "empty", url: "   ", want: navBlock},
		{name: "malformed", url: "://not-a-url", want: navBlock},
		{name: "relative without scheme", url: "/books/1", want: navBlock},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			if got := classifyNavigation(tc.url, origin); got != tc.want {
				t.Fatalf("classifyNavigation(%q, %q) = %v, want %v", tc.url, origin, got, tc.want)
			}
		})
	}
}

func TestClassifyNavigationDynamicOrigin(t *testing.T) {
	oldURL := "http://127.0.0.1:8080/books/1"
	newURL := "http://127.0.0.1:9090/books/1"

	if got := classifyNavigation(oldURL, "http://127.0.0.1:8080"); got != navAllow {
		t.Fatalf("old URL against old origin = %v, want navAllow", got)
	}
	if got := classifyNavigation(oldURL, "http://127.0.0.1:9090"); got != navOpenExternal {
		t.Fatalf("old URL against new origin = %v, want navOpenExternal", got)
	}
	if got := classifyNavigation(newURL, "http://127.0.0.1:9090"); got != navAllow {
		t.Fatalf("new URL against new origin = %v, want navAllow", got)
	}
}

func TestDownloadFilters(t *testing.T) {
	tests := []struct {
		name string
		file string
		want []mygo.FileFilter
	}{
		{name: "json", file: "history.json", want: []mygo.FileFilter{{Name: "JSON 文件", Extensions: []string{"json"}}}},
		{name: "json uppercase", file: "HISTORY.JSON", want: []mygo.FileFilter{{Name: "JSON 文件", Extensions: []string{"json"}}}},
		{name: "md", file: "book.md", want: []mygo.FileFilter{{Name: "Markdown 文件", Extensions: []string{"md", "markdown"}}}},
		{name: "markdown", file: "book.markdown", want: []mygo.FileFilter{{Name: "Markdown 文件", Extensions: []string{"md", "markdown"}}}},
		{name: "other", file: "export.txt", want: []mygo.FileFilter{{Name: "所有文件", Extensions: []string{"*"}}}},
		{name: "empty", file: "", want: []mygo.FileFilter{{Name: "所有文件", Extensions: []string{"*"}}}},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			if got := downloadFilters(tc.file); !reflect.DeepEqual(got, tc.want) {
				t.Fatalf("downloadFilters(%q) = %+v, want %+v", tc.file, got, tc.want)
			}
		})
	}
}
