# Changelog

## [0.0.4] - 2026-12-25

### 简体中文

**新增**

- 新增独立 `desktop/` 子模块与基于 MyGo 的轻量桌面客户端（Windows 无控制台单文件 `.exe`、Linux `.AppImage`），复用现有本地 SQLite 与 loopback HTTP/MCP 服务。
- 支持系统托盘常驻、关闭主窗口最小化到托盘并保持 `/mcp` 在线，以及 `desktop.json` 原子持久化配置与原生设置小窗（端口策略、SQLite 路径与热重启失败回滚）。
- 支持 WebView 外链转交系统默认浏览器、JSON/Markdown 导出原生保存对话框、渲染进程崩溃重载提示与固定端口冲突选择弹窗。

**优化**

- 将本地存储迁移、HTTP/MCP 服务装配与端口策略抽至 `internal/localapp`，支持默认自动回退端口与固定端口显式报错，并保持无头 CLI 零 GUI 依赖。

### English

**Added**

- Added an isolated `desktop/` submodule and lightweight MyGo desktop client (console-free Windows `.exe` and Linux `.AppImage`) sharing the local SQLite and loopback HTTP/MCP runtime.
- Added system tray residency to keep `/mcp` online when closing the main window, atomic `desktop.json` persistence, and a native settings window supporting port strategy, SQLite path, and hot-restart rollback.
- Added WebView external link handoff to the default browser, native save dialogs for JSON/Markdown export, render-process crash reload prompts, and fixed-port conflict recovery dialogs.

**Changed**

- Extracted local storage migration, HTTP/MCP server assembly, and port policy into `internal/localapp`, supporting automatic port fallback and explicit fixed-port conflict errors while keeping the headless CLI free of GUI dependencies.

## [0.0.3] - 2026-12-21

### 简体中文

**优化**

- 优化上下文分页与共享事件影响分支查询，减少大书读取与写入时的数据库开销。
- 收紧 SQLite 并发与双存储约束校验，避免重复启动校验和跨分支引用不一致。
- 关系图滚动时不再触发整图重绘，并在全部缩放级别保留泳道标签。

**修复**

- 规范化幂等追加请求参数，统一 HTTP 与 MCP 的导入可选字段，并补充批次与归档规模上限。
- 托管模式下退出维护者会话会轮换服务端会话版本，使其他设备上的旧会话同步失效。
- 会话过期返回 401 时保留当前编辑草稿，重新完成认证后可直接继续提交。
- 强化边缘响应安全头、静态资源缓存策略、密钥扫描规则与只读容器健康检查。

### English

**Changed**

- Reduced database work during context pagination and shared-event impact analysis for larger books.
- Tightened SQLite concurrency handling and dual-store constraints while avoiding redundant startup checks.
- Eliminated full graph re-renders on scroll and kept lane labels visible across all zoom levels.

**Fixed**

- Normalized idempotent append payloads, aligned optional HTTP and MCP import fields, and enforced batch and archive size limits.
- Ending a maintainer session in hosted mode rotates the server session epoch, invalidating older sessions on other devices.
- Preserved unsaved composer drafts when a request receives 401 so submission can resume after re-authenticating.
- Hardened edge security headers, static asset caching, secret scanning rules, and read-only container health checks.

## [0.0.2] - 2026-12-13

### 简体中文

**新增**

- Linux 和 Windows 可直接运行单个程序，内置网页和 SQLite，也可连接 PostgreSQL。
- 支持将史书设为公开或私密；访客可只读浏览公开史书的正文、关系图和分支比较。
- 支持修订史书、分支和事件。修改共享记录前可查看受影响的分支，删除操作会检查分支依赖。
- 支持导出单书 JSON 和 Markdown。导入 JSON 会生成独立的私密副本。
- 配色、字体、画面氛围与动效可四轴独立设置。关系图将 Agent 交接移入工具栏。

**兼容性**

- 续写和修订需要提供读取时的内容版本。分页读取遇到修订时需重新读取第一页。

### English

**Added**

- Run a single executable on Linux or Windows with an embedded web interface and SQLite, or connect to PostgreSQL.
- Set book visibility to public or private so visitors can read public chronicles, graphs, and branch comparisons in read-only mode.
- Edit books, branches and events. Review the branches affected by a shared edit before confirming it. Deletion checks branch dependencies.
- Export a book as JSON or Markdown. Importing JSON creates an independent private copy.
- Set the color scheme, font style, surface and motion independently across four axes. The graph toolbar now opens the agent handoff panel.

**Compatibility**

- Appends and edits require the revision returned by the read. Restart pagination from the first page if the history changes.

## [0.0.1] - 2026-12-13

### 简体中文

**新增**

- 在同一分叉点比较两条后续，选择一侧阅读或交给 Agent 继续写。
- 书架分别显示上次阅读和最近续写入口。可从正文、关系图或比较页复制 Agent 交接指令。
- 在本地书架查看 PostgreSQL 中的史书。数据库不可用时，书架提供重试操作。
- 从书架建书，在基线分支录入事件及资料来源，并用事件链接重开正文。
- 从可见事件分叉，保存假设并独立续写。一次续写可原子提交多条事件和因果关系。
- 外部 Agent 可通过本地 MCP 建书、查找分支、读取继承前史并提交续写。
- 在全书关系图中浏览分支、前驱和因果关系，并在图与正文之间保留事件定位。
- Go 支持私人托管模式。可信网关分别转发浏览器 API 和 Agent MCP 请求，MCP 返回配置的 HTTPS 深链。

### English

**Added**

- Compare two continuations from a common fork point and choose either side to read or hand off to an agent.
- Open the last reading position or latest append from the bookshelf and copy agent instructions from the reader, graph, or comparison page.
- View books stored in PostgreSQL on the local bookshelf. The bookshelf offers a retry when the database is unavailable.
- Create a book from the bookshelf, record events and sources on the baseline branch, and reopen the history from an event link.
- Fork from a visible event, save a hypothesis, and advance the branch independently. An append can commit multiple events and causal links atomically.
- External agents can use local MCP to create books, find branches, read inherited history, and submit continuations.
- Explore branches, predecessors, and causal links in the book graph. Event selection carries between the graph and the reader.
- Go supports private hosting. A trusted gateway forwards browser API and agent MCP requests separately, and MCP returns deep links on the configured HTTPS origin.
