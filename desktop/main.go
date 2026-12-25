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

	var (
		mu      sync.Mutex
		mainWin *mygo.Window
		rt      *localapp.Runtime
	)

	mygo.App.OnSecondInstance(func(_ []string, _ string) {
		mu.Lock()
		win := mainWin
		mu.Unlock()
		if win != nil {
			win.Restore()
			win.Show()
			win.Focus()
		}
	})

	mygo.App.WhenReady(func() {
		if !mygo.WebViewAvailable() {
			log.Printf("regyre-desktop: system WebView runtime is unavailable")
			go func() {
				mygo.Dialog.Error("regyre", "System WebView runtime is unavailable. Please install Microsoft Edge WebView2 (Windows) or WebKitGTK 6.0 (Linux).")
				mygo.App.Quit()
			}()
			return
		}

		started, err := localapp.Start(context.Background(), localapp.Options{
			Port:     localapp.DefaultPort,
			PortMode: localapp.PortModeAuto,
		})
		if err != nil {
			log.Printf("regyre-desktop: start local server failed: %v", err)
			go func() {
				mygo.Dialog.Error("regyre", fmt.Sprintf("Failed to start local server: %v", err))
				mygo.App.Quit()
			}()
			return
		}

		mu.Lock()
		rt = started
		mu.Unlock()

		log.Printf("regyre-desktop listening at %s (fallback=%v)", started.Origin, started.PortFallback)
		log.Printf("regyre-desktop mcp at %s", started.MCPURL)
		log.Printf("regyre-desktop database: %s", started.SQLitePath)

		go func() {
			if err, ok := <-started.Err(); ok && err != nil {
				log.Printf("regyre-desktop: local server error: %v", err)
			}
		}()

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

		mu.Lock()
		mainWin = win
		mu.Unlock()

		_ = win.SetIcon(logo.AppIconPNG)
		if runtime.GOOS == "darwin" {
			_ = mygo.App.Dock.SetIcon(logo.AppIconPNG)
		}

		win.OnReadyToShow(func() {
			win.Show()
		})
		win.OnClosed(func() {
			mu.Lock()
			if mainWin == win {
				mainWin = nil
			}
			mu.Unlock()
		})
	})

	runErr := mygo.App.Run()

	mu.Lock()
	activeRT := rt
	rt = nil
	mu.Unlock()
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
