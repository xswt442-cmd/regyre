package main

import (
	"fmt"
	"log"

	"github.com/egoist/mygo"
	"github.com/xswt442-cmd/regyre/logo"
)

func mcpStatusLabel(mcpURL string, configuredPort int, fallback bool) string {
	if mcpURL == "" {
		return "MCP: 未启动"
	}
	if fallback {
		return fmt.Sprintf("MCP: %s（%d 已占用，已自动切换）", mcpURL, configuredPort)
	}
	return fmt.Sprintf("MCP: %s", mcpURL)
}

func (a *desktopApp) initTray() {
	tray, err := mygo.NewTray(mygo.TrayOptions{
		Icon:    logo.TrayIconPNG,
		ToolTip: "regyre",
	})
	if err != nil {
		log.Printf("regyre-desktop: tray unavailable, closing main window will quit: %v", err)
		a.lifecycle.SetTrayAvailable(false)
		return
	}
	a.mu.Lock()
	a.tray = tray
	a.mu.Unlock()
	a.lifecycle.SetTrayAvailable(true)

	tray.SetMenu(a.buildTrayMenu())
	tray.OnMenuWillOpen(func() {
		tray.SetMenu(a.buildTrayMenu())
	})
	tray.OnClick(func() {
		a.showMainWindow()
	})
}

func (a *desktopApp) refreshTrayMenu() {
	a.mu.Lock()
	tray := a.tray
	a.mu.Unlock()
	if tray != nil {
		tray.SetMenu(a.buildTrayMenu())
	}
}

func (a *desktopApp) buildTrayMenu() *mygo.Menu {
	a.mu.Lock()
	rt := a.rt
	cfg := a.cfg
	a.mu.Unlock()

	var mcpURL, origin string
	var fallback bool
	if rt != nil {
		mcpURL = rt.MCPURL
		origin = rt.Origin
		fallback = rt.PortFallback
	}

	return mygo.NewMenu([]*mygo.MenuItem{
		{
			ID:    "open",
			Label: "打开主窗口",
			Click: func(_ *mygo.MenuItem, _ *mygo.Window) {
				a.showMainWindow()
			},
		},
		{ID: "sep-1", Type: mygo.MenuItemSeparator},
		{
			ID:       "mcp-status",
			Label:    mcpStatusLabel(mcpURL, cfg.Port, fallback),
			Disabled: true,
		},
		{
			ID:       "copy-mcp",
			Label:    "复制 MCP 地址",
			Disabled: mcpURL == "",
			Click: func(_ *mygo.MenuItem, _ *mygo.Window) {
				mygo.Clipboard.WriteText(mcpURL)
			},
		},
		{
			ID:       "open-browser",
			Label:    "在浏览器中打开",
			Disabled: origin == "",
			Click: func(_ *mygo.MenuItem, _ *mygo.Window) {
				target := origin + "/"
				go func() {
					if err := mygo.Shell.OpenExternal(target); err != nil {
						log.Printf("regyre-desktop: open browser failed: %v", err)
					}
				}()
			},
		},
		{ID: "sep-2", Type: mygo.MenuItemSeparator},
		{
			ID:    "settings",
			Label: "设置…",
			Click: func(_ *mygo.MenuItem, _ *mygo.Window) {
				a.openSettingsWindow()
			},
		},
		{ID: "sep-3", Type: mygo.MenuItemSeparator},
		{
			ID:    "quit",
			Label: "退出 regyre",
			Click: func(_ *mygo.MenuItem, _ *mygo.Window) {
				mygo.App.Quit()
			},
		},
	})
}
