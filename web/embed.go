package web

import (
	"embed"
	"io/fs"
)

//go:embed all:dist
var embedded embed.FS

// DistFS returns the embedded production web bundle rooted at dist.
func DistFS() (fs.FS, error) {
	return fs.Sub(embedded, "dist")
}
