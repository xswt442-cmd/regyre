package main

import (
	"context"
	"flag"
	"fmt"
	"log"
	"os"
	"runtime"
	"sync"
	"time"

	"github.com/egoist/mygo"
	"github.com/xswt442-cmd/regyre/internal/localapp"
	"github.com/xswt442-cmd/regyre/logo"
)

var version = "dev"

type desktopApp struct {
	mu          sync.Mutex
	cfgPath     string
	cfg         Config
	rt          *localapp.Runtime
	mainWin     *mygo.Window
	settingsWin *mygo.Window
	tray        *mygo.Tray
	lifecycle   *Lifecycle
}

func (a *desktopApp) currentConfig() Config {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.cfg
}

func (a *desktopApp) showMainWindow() {
	a.mu.Lock()
	win := a.mainWin
	a.mu.Unlock()
	if win != nil {
		win.Restore()
		win.Show()
		win.Focus()
	}
}

func (a *desktopApp) watchRuntimeErr(rt *localapp.Runtime) {
	go func() {
		if err, ok := <-rt.Err(); ok && err != nil {
			log.Printf("regyre-desktop: local server error: %v", err)
		}
	}()
}

func parseArgs(args []string) (showVersion bool, err error) {
	fs := flag.NewFlagSet("regyre-desktop", flag.ContinueOnError)
	ver := fs.Bool("version", false, "Print version and exit")
	if err := fs.Parse(args); err != nil {
		return false, err
	}
	return *ver, nil
}

func main() {
	showVersion, err := parseArgs(os.Args[1:])
	if err != nil {
		fmt.Fprintf(os.Stderr, "regyre-desktop: %v\n", err)
		os.Exit(2)
	}
	if showVersion {
		fmt.Printf("regyre-desktop %s\n", version)
		return
	}

	mygo.App.SetName("regyre")
	mygo.App.SetVersion(version)

	if !mygo.App.RequestSingleInstanceLock() {
		return
	}

	cfgPath, cfgPathErr := DefaultConfigPath()
	var initialCfg Config
	var cfgLoadErr error
	if cfgPathErr != nil {
		cfgLoadErr = cfgPathErr
	} else {
		initialCfg, cfgLoadErr = LoadConfig(cfgPath)
	}

	app := &desktopApp{
		cfgPath:   cfgPath,
		cfg:       initialCfg,
		lifecycle: NewLifecycle(),
	}

	mygo.App.OnWindowAllClosed(func() {})
	mygo.App.OnBeforeQuit(func(e *mygo.QuitEvent) {
		app.lifecycle.BeginQuit(e.SessionEnding)
	})
	mygo.App.OnQuitCanceled(func() {
		app.lifecycle.CancelQuit()
	})
	mygo.App.OnSecondInstance(func(_ []string, _ string) {
		app.showMainWindow()
	})

	mygo.App.WhenReady(func() {
		if cfgLoadErr != nil {
			log.Printf("regyre-desktop: load config failed: %v", cfgLoadErr)
			go func() {
				mygo.Dialog.Error("regyre", fmt.Sprintf("Failed to load desktop configuration (%s):\n%v\n\nThe file has not been modified.", cfgPath, cfgLoadErr))
				mygo.App.Quit()
			}()
			return
		}

		if !mygo.WebViewAvailable() {
			log.Printf("regyre-desktop: system WebView runtime is unavailable")
			go func() {
				mygo.Dialog.Error("regyre", "System WebView runtime is unavailable. Please install Microsoft Edge WebView2 (Windows) or WebKitGTK 6.0 (Linux).")
				mygo.App.Quit()
			}()
			return
		}

		started, err := localapp.Start(context.Background(), initialCfg.LocalAppOptions())
		if err != nil {
			log.Printf("regyre-desktop: start local server failed: %v", err)
			go func() {
				mygo.Dialog.Error("regyre", fmt.Sprintf("Failed to start local server: %v", err))
				mygo.App.Quit()
			}()
			return
		}

		app.mu.Lock()
		app.rt = started
		app.mu.Unlock()

		log.Printf("regyre-desktop listening at %s (fallback=%v)", started.Origin, started.PortFallback)
		log.Printf("regyre-desktop mcp at %s", started.MCPURL)
		log.Printf("regyre-desktop database: %s", started.SQLitePath)
		app.watchRuntimeErr(started)

		app.initTray()

		win := mygo.NewWindow(mygo.WindowOptions{
			Title:           "regyre",
			Width:           1280,
			Height:          840,
			MinWidth:        900,
			MinHeight:       600,
			StateKey:        "main",
			Hidden:          true,
			BackgroundColor: "light-dark(#f6f1e7, #1b1712)",
			URL:             started.Origin + "/",
		})

		app.mu.Lock()
		app.mainWin = win
		app.mu.Unlock()

		_ = win.SetIcon(logo.AppIconPNG)
		if runtime.GOOS == "darwin" {
			_ = mygo.App.Dock.SetIcon(logo.AppIconPNG)
		}

		win.OnReadyToShow(func() {
			win.Show()
		})
		win.OnClose(func(e *mygo.CloseEvent) {
			switch app.lifecycle.OnMainWindowClose(app.currentConfig().CloseBehavior) {
			case CloseActionHide:
				e.PreventDefault()
				win.Hide()
			case CloseActionQuit:
				mygo.App.Quit()
			case CloseActionAllow:
			}
		})
		win.OnClosed(func() {
			app.mu.Lock()
			if app.mainWin == win {
				app.mainWin = nil
			}
			app.mu.Unlock()
		})
	})

	runErr := mygo.App.Run()

	app.mu.Lock()
	activeTray := app.tray
	app.tray = nil
	activeRT := app.rt
	app.rt = nil
	app.mu.Unlock()

	if activeTray != nil {
		activeTray.Destroy()
	}
	if activeRT != nil {
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		if err := activeRT.Close(shutdownCtx); err != nil {
			log.Printf("regyre-desktop: close local server: %v", err)
		}
		cancel()
	}

	if runErr != nil {
		log.Fatal(runErr)
	}
}
