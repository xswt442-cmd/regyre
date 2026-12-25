package main

import (
	"errors"
	"fmt"
	"log"
	"net/url"
	"path/filepath"
	"strings"

	"github.com/egoist/mygo"
)

type navAction int

const (
	navAllow navAction = iota
	navOpenExternal
	navBlock
)

func classifyNavigation(targetURL, localOrigin string) navAction {
	raw := strings.TrimSpace(targetURL)
	if raw == "" {
		return navBlock
	}
	u, err := url.Parse(raw)
	if err != nil || u.Scheme == "" {
		return navBlock
	}

	switch strings.ToLower(u.Scheme) {
	case "about":
		if strings.EqualFold(u.Opaque, "blank") {
			return navAllow
		}
		return navBlock
	case "blob", "data":
		return navAllow
	case "mailto":
		return navOpenExternal
	case "http", "https":
		if u.Host == "" {
			return navBlock
		}
		if localOrigin != "" {
			if orig, err := url.Parse(localOrigin); err == nil &&
				strings.EqualFold(u.Scheme, orig.Scheme) &&
				strings.EqualFold(u.Host, orig.Host) {
				return navAllow
			}
		}
		return navOpenExternal
	default:
		return navBlock
	}
}

func downloadFilters(suggestedName string) []mygo.FileFilter {
	switch strings.ToLower(filepath.Ext(strings.TrimSpace(suggestedName))) {
	case ".json":
		return []mygo.FileFilter{{Name: "JSON 文件", Extensions: []string{"json"}}}
	case ".md", ".markdown":
		return []mygo.FileFilter{{Name: "Markdown 文件", Extensions: []string{"md", "markdown"}}}
	default:
		return []mygo.FileFilter{{Name: "所有文件", Extensions: []string{"*"}}}
	}
}

func (a *desktopApp) currentOrigin() string {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.rt == nil {
		return ""
	}
	return a.rt.Origin
}

func (a *desktopApp) attachWebViewHandlers(win *mygo.Window) {
	page := win.Page()
	if page == nil {
		return
	}

	page.OnWillNavigate(func(e *mygo.NavigateEvent) {
		action := classifyNavigation(e.URL, a.currentOrigin())
		if action != navAllow {
			e.PreventDefault()
			if action == navOpenExternal && e.UserInitiated {
				target := e.URL
				go func() {
					if err := mygo.Shell.OpenExternal(target); err != nil {
						log.Printf("regyre-desktop: open external URL failed: %v", err)
					}
				}()
			}
		}
	})

	page.SetWindowOpenHandler(func(req mygo.WindowOpenRequest) *mygo.WindowOptions {
		if req.UserInitiated && classifyNavigation(req.URL, a.currentOrigin()) == navOpenExternal {
			target := req.URL
			go func() {
				if err := mygo.Shell.OpenExternal(target); err != nil {
					log.Printf("regyre-desktop: open external popup URL failed: %v", err)
				}
			}()
		}
		return nil
	})

	page.OnWillDownload(func(e *mygo.DownloadEvent) {
		path, err := mygo.Dialog.Save(mygo.SaveDialogOptions{
			Parent:      win,
			Title:       "导出史书",
			DefaultPath: e.Path,
			Filters:     downloadFilters(e.SuggestedName),
		})
		if err != nil || strings.TrimSpace(path) == "" {
			e.PreventDefault()
			return
		}
		e.Path = path
	})

	page.OnDownloadDone(func(d *mygo.Download) {
		if d.Err == nil {
			log.Printf("regyre-desktop: exported file to %s", d.Path)
			return
		}
		if errors.Is(d.Err, mygo.ErrDownloadCanceled) {
			return
		}
		errText := d.Err.Error()
		go mygo.Dialog.Error("导出失败", errText)
	})

	page.OnRenderProcessGone(func(reason string) {
		log.Printf("regyre-desktop: webview render process gone: %s", reason)
		go func() {
			res, err := mygo.Dialog.Message(mygo.MessageOptions{
				Type:          mygo.MessageError,
				Title:         "regyre",
				Message:       "页面渲染进程意外退出",
				Detail:        fmt.Sprintf("原因：%s\n是否重新加载页面？", reason),
				Buttons:       []string{"重新加载", "取消"},
				DefaultButton: 0,
				CancelButton:  1,
			})
			if err == nil && res.Button == 0 {
				mygo.App.WhenReady(func() {
					if p := win.Page(); p != nil {
						p.Reload()
					}
				})
			}
		}()
	})
}
