package main

import (
	"context"
	"errors"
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

var version = "0.0.4"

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

func (a *desktopApp) openMainWindow(started *localapp.Runtime) {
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

	a.mu.Lock()
	a.mainWin = win
	a.mu.Unlock()

	_ = win.SetIcon(logo.AppIconPNG)
	if runtime.GOOS == "darwin" {
		_ = mygo.App.Dock.SetIcon(logo.AppIconPNG)
	}
	a.attachWebViewHandlers(win)

	win.OnReadyToShow(func() {
		win.Show()
	})
	win.OnClose(func(e *mygo.CloseEvent) {
		switch a.lifecycle.OnMainWindowClose(a.currentConfig().CloseBehavior) {
		case CloseActionHide:
			e.PreventDefault()
			win.Hide()
		case CloseActionQuit:
			mygo.App.Quit()
		case CloseActionAllow:
		}
	})
	win.OnClosed(func() {
		a.mu.Lock()
		if a.mainWin == win {
			a.mainWin = nil
		}
		a.mu.Unlock()
	})
}

func (a *desktopApp) startWithRuntime(started *localapp.Runtime) {
	a.mu.Lock()
	a.rt = started
	hasTray := a.tray != nil
	a.mu.Unlock()

	log.Printf("regyre-desktop listening at %s (fallback=%v)", started.Origin, started.PortFallback)
	log.Printf("regyre-desktop mcp at %s", started.MCPURL)
	log.Printf("regyre-desktop database: %s", started.SQLitePath)
	a.watchRuntimeErr(started)

	if !hasTray {
		a.initTray()
	} else {
		a.refreshTrayMenu()
	}
	a.openMainWindow(started)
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
				mygo.Dialog.Error("regyre", "未检测到可用的系统 WebView 运行时。\n\nWindows 请安装 Microsoft Edge WebView2 Runtime；\nLinux 请安装 GTK 4.14+ 与 WebKitGTK 6.0。")
				mygo.App.Quit()
			}()
			return
		}

		started, err := localapp.Start(context.Background(), initialCfg.LocalAppOptions())
		if err != nil {
			log.Printf("regyre-desktop: start local server failed: %v", err)
			if errors.Is(err, localapp.ErrPortInUse) {
				go func() {
					res, msgErr := mygo.Dialog.Message(mygo.MessageOptions{
						Type:          mygo.MessageWarning,
						Title:         "regyre",
						Message:       fmt.Sprintf("固定端口 %d 已被占用", initialCfg.Port),
						Detail:        "可临时改用空闲端口启动（不修改当前固定端口配置）、打开设置调整端口，或退出程序。",
						Buttons:       []string{"临时改用空闲端口启动", "打开设置…", "退出"},
						DefaultButton: 0,
						CancelButton:  2,
					})
					mygo.App.WhenReady(func() {
						if msgErr != nil || res.Button == 2 {
							mygo.App.Quit()
							return
						}
						if res.Button == 1 {
							app.initTray()
							app.openSettingsWindow()
							return
						}
						fallbackRT, fbErr := localapp.Start(context.Background(), localapp.Options{
							Port:       initialCfg.Port,
							PortMode:   localapp.PortModeAuto,
							SQLitePath: initialCfg.SQLitePath,
						})
						if fbErr != nil {
							log.Printf("regyre-desktop: fallback start failed: %v", fbErr)
							go func() {
								mygo.Dialog.Error("regyre", fmt.Sprintf("Failed to start local server: %v", fbErr))
								mygo.App.Quit()
							}()
							return
						}
						app.startWithRuntime(fallbackRT)
					})
				}()
				return
			}
			go func() {
				mygo.Dialog.Error("regyre", fmt.Sprintf("Failed to start local server: %v", err))
				mygo.App.Quit()
			}()
			return
		}

		app.startWithRuntime(started)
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
