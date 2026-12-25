package main

import (
	"context"
	"fmt"
	"log"
	"strconv"
	"strings"
	"time"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
	"github.com/xswt442-cmd/regyre/internal/localapp"
	"github.com/xswt442-cmd/regyre/logo"
)

type SettingsCallbacks struct {
	DefaultSQLitePath string
	BrowseOpen        func(onPicked func(path string))
	BrowseSave        func(onPicked func(path string))
	OnSave            func(next Config, done func(error))
	OnCancel          func()
}

func dbModeOf(sqlitePath string) string {
	if strings.TrimSpace(sqlitePath) == "" {
		return "default"
	}
	return "custom"
}

func buildSettingsView(initial Config, cb SettingsCallbacks) func() {
	return func() {
		portText := ui.NewSignal(strconv.Itoa(initial.Port))
		portMode := ui.NewSignal(initial.PortMode)
		dbMode := ui.NewSignal(dbModeOf(initial.SQLitePath))
		customPath := ui.NewSignal(strings.TrimSpace(initial.SQLitePath))
		closeBehavior := ui.NewSignal(initial.CloseBehavior)
		errMsg := ui.NewSignal("")
		saving := ui.NewSignal(false)

		effectiveDB := func() string {
			if dbMode.Get() == "default" {
				if cb.DefaultSQLitePath != "" {
					return "当前生效：" + cb.DefaultSQLitePath
				}
				return "当前生效：系统默认路径"
			}
			p := strings.TrimSpace(customPath.Get())
			if p == "" {
				return "当前生效：请选择或输入 SQLite 文件路径"
			}
			return "当前生效：" + p
		}

		submit := func() {
			if saving.Peek() {
				return
			}
			rawPort := strings.TrimSpace(portText.Peek())
			port, err := strconv.Atoi(rawPort)
			if err != nil || port < 1 || port > 65535 {
				errMsg.Set("端口号必须是 1–65535 之间的整数")
				return
			}
			sqlitePath := ""
			if dbMode.Peek() == "custom" {
				sqlitePath = strings.TrimSpace(customPath.Peek())
				if sqlitePath == "" {
					errMsg.Set("自定义模式下请填写或选择 SQLite 数据库文件路径")
					return
				}
			}
			next := Config{
				Port:          port,
				PortMode:      portMode.Peek(),
				SQLitePath:    sqlitePath,
				CloseBehavior: closeBehavior.Peek(),
			}
			if err := ValidateConfig(next); err != nil {
				errMsg.Set(err.Error())
				return
			}
			errMsg.Set("")
			saving.Set(true)
			if cb.OnSave != nil {
				cb.OnSave(next, func(saveErr error) {
					saving.Set(false)
					if saveErr != nil {
						errMsg.Set(saveErr.Error())
					}
				})
			} else {
				saving.Set(false)
			}
		}

		ui.Column().Style(
			style.Padding(14),
			style.Gap(10),
			style.Width(style.Percent(100)),
		).Children(func() {
			// Section 1: Port & strategy
			ui.Column().Style(style.Gap(4)).Children(func() {
				ui.Text("监听端口与冲突策略").Style(style.FontWeight(style.Bold))
				ui.Row().Style(style.Gap(8), style.Align(style.Center)).Children(func() {
					ui.Text("端口")
					ui.TextInput(portText).Label("监听端口号").Placeholder("8080")
				})
				ui.RadioGroup(func() {
					ui.Radio(portMode, PortModeAuto, "优先此端口，占用时自动回退（推荐）")
					ui.Radio(portMode, PortModeFixed, "固定此端口，占用时报错提示")
				}).Label("端口冲突策略")
			})

			// Section 2: SQLite path
			ui.Column().Style(style.Gap(4)).Children(func() {
				ui.Text("SQLite 数据库路径").Style(style.FontWeight(style.Bold))
				ui.RadioGroup(func() {
					ui.Radio(dbMode, "default", "默认路径（与 CLI 共用）")
					ui.Radio(dbMode, "custom", "自定义文件")
				}).Label("SQLite 数据库路径")
				ui.Text(effectiveDB).Style(style.TextColor(style.Palette.TextMuted))
				ui.Show(func() bool { return dbMode.Get() == "custom" }, func() {
					ui.Row().Style(style.Gap(6), style.Align(style.Center)).Children(func() {
						ui.TextInput(customPath).Label("自定义数据库路径").Placeholder("输入或选择 .db 文件路径")
						ui.Button("选择已有…").OnClick(func() {
							if cb.BrowseOpen != nil {
								cb.BrowseOpen(func(picked string) {
									if strings.TrimSpace(picked) != "" {
										customPath.Set(picked)
									}
								})
							}
						})
						ui.Button("新建路径…").OnClick(func() {
							if cb.BrowseSave != nil {
								cb.BrowseSave(func(picked string) {
									if strings.TrimSpace(picked) != "" {
										customPath.Set(picked)
									}
								})
							}
						})
					})
				})
			})

			// Section 3: Close behavior
			ui.Column().Style(style.Gap(4)).Children(func() {
				ui.Text("关闭主窗口时").Style(style.FontWeight(style.Bold))
				ui.RadioGroup(func() {
					ui.Radio(closeBehavior, CloseBehaviorMinimizeToTray, "最小化到系统托盘（保持 MCP 在线）")
					ui.Radio(closeBehavior, CloseBehaviorQuit, "直接退出程序")
				}).Label("关闭主窗口时")
			})

			ui.Text("修改端口或数据库路径后会重启本地服务并刷新主窗口；仅修改关闭行为立即生效。").Style(style.TextColor(style.Palette.TextMuted))

			ui.Show(func() bool { return errMsg.Get() != "" }, func() {
				ui.Text(errMsg).Style(style.TextColor(style.RGB(190, 42, 42)))
			})

			ui.Row().Style(style.Gap(8), style.Justify(style.End), style.Align(style.Center)).Children(func() {
				ui.Button("取消").OnClick(func() {
					if cb.OnCancel != nil {
						cb.OnCancel()
					}
				})
				ui.PrimaryButton("保存").OnClick(submit)
			})
		})
	}
}

func applyRuntimeConfig(
	ctx context.Context,
	cfgPath string,
	prev Config,
	prevRT *localapp.Runtime,
	next Config,
) (*localapp.Runtime, bool, error) {
	if err := ValidateConfig(next); err != nil {
		return prevRT, false, err
	}
	if !next.NeedsRuntimeRestart(prev) {
		if err := SaveConfig(cfgPath, next); err != nil {
			return prevRT, false, err
		}
		return prevRT, false, nil
	}

	mustStopFirst := prevRT != nil && next.PortMode == PortModeFixed && next.Port == prevRT.Port
	if mustStopFirst {
		closeCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
		_ = prevRT.Close(closeCtx)
		cancel()

		newRT, err := localapp.Start(ctx, next.LocalAppOptions())
		if err != nil {
			restored, rbErr := localapp.Start(ctx, prev.LocalAppOptions())
			if rbErr != nil {
				return nil, false, fmt.Errorf("重启服务失败：%w（回滚失败：%v）", err, rbErr)
			}
			return restored, false, fmt.Errorf("重启服务失败，已回滚到原配置：%w", err)
		}
		if err := SaveConfig(cfgPath, next); err != nil {
			closeCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
			_ = newRT.Close(closeCtx)
			cancel()
			restored, rbErr := localapp.Start(ctx, prev.LocalAppOptions())
			if rbErr != nil {
				return nil, false, fmt.Errorf("保存配置失败：%w（回滚失败：%v）", err, rbErr)
			}
			return restored, false, fmt.Errorf("保存配置失败，已回滚到原配置：%w", err)
		}
		return newRT, true, nil
	}

	newRT, err := localapp.Start(ctx, next.LocalAppOptions())
	if err != nil {
		return prevRT, false, fmt.Errorf("启动新服务失败，原服务保持运行：%w", err)
	}
	if err := SaveConfig(cfgPath, next); err != nil {
		closeCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
		_ = newRT.Close(closeCtx)
		cancel()
		return prevRT, false, fmt.Errorf("保存配置失败：%w", err)
	}
	if prevRT != nil {
		closeCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
		if closeErr := prevRT.Close(closeCtx); closeErr != nil {
			log.Printf("regyre-desktop: close previous runtime: %v", closeErr)
		}
		cancel()
	}
	return newRT, true, nil
}

func (a *desktopApp) openSettingsWindow() {
	a.mu.Lock()
	if existing := a.settingsWin; existing != nil {
		a.mu.Unlock()
		existing.Restore()
		existing.Show()
		existing.Focus()
		return
	}
	initial := a.cfg
	cfgPath := a.cfgPath
	a.mu.Unlock()

	defaultDB, _ := localapp.DefaultSQLitePath()

	var settingsWin *mygo.Window
	cb := SettingsCallbacks{
		DefaultSQLitePath: defaultDB,
		BrowseOpen: func(onPicked func(path string)) {
			go func() {
				paths, err := mygo.Dialog.Open(mygo.OpenDialogOptions{
					Parent: settingsWin,
					Title:  "选择 SQLite 数据库文件",
					Filters: []mygo.FileFilter{
						{Name: "SQLite 数据库", Extensions: []string{"db", "sqlite", "sqlite3"}},
					},
				})
				if err != nil || len(paths) == 0 {
					return
				}
				picked := paths[0]
				mygo.App.WhenReady(func() { onPicked(picked) })
			}()
		},
		BrowseSave: func(onPicked func(path string)) {
			go func() {
				path, err := mygo.Dialog.Save(mygo.SaveDialogOptions{
					Parent:      settingsWin,
					Title:       "选择或新建 SQLite 数据库路径",
					DefaultPath: "regyre.db",
					Filters: []mygo.FileFilter{
						{Name: "SQLite 数据库", Extensions: []string{"db", "sqlite", "sqlite3"}},
					},
				})
				if err != nil || path == "" {
					return
				}
				mygo.App.WhenReady(func() { onPicked(path) })
			}()
		},
		OnCancel: func() {
			if settingsWin != nil {
				settingsWin.Close()
			}
		},
		OnSave: func(next Config, done func(error)) {
			a.mu.Lock()
			prev := a.cfg
			prevRT := a.rt
			a.mu.Unlock()

			go func() {
				activeRT, restarted, err := applyRuntimeConfig(context.Background(), cfgPath, prev, prevRT, next)
				mygo.App.WhenReady(func() {
					a.mu.Lock()
					if activeRT != nil {
						a.rt = activeRT
					} else if err != nil {
						a.rt = nil
					}
					if err == nil {
						a.cfg = next
					}
					mainWin := a.mainWin
					a.mu.Unlock()

					a.refreshTrayMenu()
					if err != nil {
						done(err)
						return
					}
					if restarted && activeRT != nil {
						a.watchRuntimeErr(activeRT)
						if mainWin == nil {
							a.openMainWindow(activeRT)
						} else if mainWin.Page() != nil {
							mainWin.Page().LoadURL(activeRT.Origin + "/")
						}
					}
					done(nil)
					if settingsWin != nil {
						settingsWin.Close()
					}
				})
			}()
		},
	}

	settingsWin = mygo.NewWindow(mygo.WindowOptions{
		Title:     "regyre 设置",
		Width:     520,
		Height:    480,
		MinWidth:  480,
		MinHeight: 420,
		StateKey:  "settings",
		Content:   ui.View(buildSettingsView(initial, cb)),
	})
	_ = settingsWin.SetIcon(logo.AppIconPNG)

	a.mu.Lock()
	a.settingsWin = settingsWin
	a.mu.Unlock()

	settingsWin.OnClosed(func() {
		a.mu.Lock()
		if a.settingsWin == settingsWin {
			a.settingsWin = nil
		}
		a.mu.Unlock()
	})
}
