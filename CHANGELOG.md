# Changelog

## [Unreleased]

### 简体中文

**新增**

- 在同一分叉点比较两条后续，选择一侧阅读或交给 Agent 继续写。
- 私人书库支持单账号密码登录。书架分别显示上次阅读和最近续写入口，正文和关系图可复制 Agent 交接指令。
- 在本地书架查看 PostgreSQL 中的史书。数据库不可用时，书架提供重试操作。
- 从书架建书，在基线分支录入事件及资料来源，并用事件链接重开正文。
- 从可见事件分叉，保存假设并独立续写。一次续写可原子提交多条事件和因果关系。
- 外部 Agent 可通过本地 MCP 建书、查找分支、读取继承前史并提交续写。
- 在全书关系图中浏览分支、前驱和因果关系，并在图与正文之间保留事件定位。
- Go 支持私人托管模式。可信网关分别转发浏览器 API 和 Agent MCP 请求，MCP 返回配置的 HTTPS 深链。

### English

**Added**

- Compare two continuations from a common fork point and choose either side to read or hand off to an agent.
- Sign in to a private library with a single owner account. Open the last reading position or latest append from the bookshelf and copy agent instructions from the reader or graph.
- View books stored in PostgreSQL on the local bookshelf. The bookshelf offers a retry when the database is unavailable.
- Create a book from the bookshelf, record events and sources on the baseline branch, and reopen the history from an event link.
- Fork from a visible event, save a hypothesis, and advance the branch independently. An append can commit multiple events and causal links atomically.
- External agents can use local MCP to create books, find branches, read inherited history, and submit continuations.
- Explore branches, predecessors, and causal links in the book graph. Event selection carries between the graph and the reader.
- Go supports private hosting. A trusted gateway forwards browser API and agent MCP requests separately, and MCP returns deep links on the configured HTTPS origin.
