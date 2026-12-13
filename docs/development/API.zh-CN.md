# regyre HTTP 与 MCP API

[English](API.en.md)

本文定义当前 HTTP 与 MCP 契约。默认服务地址为 `http://127.0.0.1:8080`，实际地址取自监听配置。安装、启动和 MCP 客户端连接示例见 [README](../../README.md)。

## 范围

HTTP API 提供书架、正文、关系图、分叉、续写和上下文读取。MCP 工具提供史书发现与创建、分支发现、分叉、上下文读取和续写，并返回可直接打开的阅读链接。

书、分支和事件 ID 为 UUID 字符串。调用方生成的操作 ID 和批次临时键是非空字符串。JSON 时间采用 RFC 3339，空列表返回空数组。

## 本地访问与安全

服务只监听回环 IP。请求的 Host 使用 `localhost` 或回环 IP。`/api/` 与 `/mcp` 的 Origin 可省略。提供时只允许单个请求头，值为 `http://` 加当前 Host。

上述 Host 和 Origin 规则适用于本机模式。托管模式要求已认证的网关和对应路由的客户端类型。浏览器写入须带配置中的公开 HTTPS Origin，MCP 可省略 Origin。见 [私人托管配置](DEPLOYMENT.zh-CN.md)。

POST 请求必须使用 `Content-Type: application/json`。JSON 解码拒绝未知字段和多余值。归档导入和 MCP 请求体上限为 64 MiB，其他 JSON 请求体上限为 1 MiB，应用处理超时为 5 秒。

## ID 与阅读链接

书、分支和事件 ID 持久稳定。正文链接采用以下形式。

```text
/books/{book}?branch={branch}&event={event}
```

关系图链接采用以下形式。

```text
/books/{book}/graph?branch={branch}&event={event}
```

比较页使用 `/books/{book}/compare?anchor={event}&left={branch}&right={branch}`。两条分支必须属于同一部书，共同前史以指定事件结束。

`event` 可以指向当前分支的共享祖先。正文页遇到无效分支时会提示并打开基线，遇到不属于当前分支的事件时会提示并定位当前末尾。关系图会根据事件所属分支调整选择。

MCP 的 `readerUrl` 和 `eventUrls` 指向阅读器。本机链接使用实际监听地址，托管链接使用配置的公开 HTTPS 地址。

## HTTP 约定

除 Markdown 下载外，API 成功响应使用 JSON。创建书、分叉和续写返回 `201 Created`。读取返回 `200 OK`。

API 响应设置 `Cache-Control: no-store`。未知 JSON 字段、缺失必填字段和非法 UUID 返回 `invalid`。

## HTTP 路由

| 方法 | 路径 | 请求 | 成功响应 |
| --- | --- | --- | --- |
| `GET` | `/api/books` | 无 | `{ "books": Book[] }` |
| `POST` | `/api/books` | `CreateBookInput` | `Book` |
| `GET` | `/api/books/{book}` | 无 | `Book` |
| `GET` | `/api/books/{book}/graph` | 无 | `BookGraph` |
| `GET` | `/api/books/{book}/branches` | 无 | `{ "branches": Branch[] }` |
| `GET` | `/api/books/{book}/branches/{branch}` | 无 | `History` |
| `POST` | `/api/books/{book}/branches/{branch}/events` | `AppendRequest` | `AppendResult` 或 `BatchResult` |
| `POST` | `/api/books/{book}/branches/{branch}/forks` | `ForkInput` | `Branch` |
| `GET` | `/api/books/{book}/branches/{branch}/context` | 查询参数 | `BranchContext` |
| `PATCH` | `/api/books/{book}` | `title, description, expectedRevision` | `MutationResult` |
| `PATCH` | `/api/books/{book}/branches/{branch}` | `name, hypothesis, expectedRevision, expectedHeadId` | `MutationResult` |
| `PATCH` | `/api/books/{book}/branches/{branch}/events/{event}` | `event: EventInput, expectedRevision, expectedHeadId, confirmedBranchIds?: string[]` | `MutationResult` |
| `DELETE` | `/api/books/{book}/branches/{branch}` | `confirm: true, expectedRevision, expectedHeadId` | `MutationResult` |
| `DELETE` | `/api/books/{book}` | `confirm: true, expectedRevision` | `MutationResult` |
| `GET` | `/api/books/{book}/export` | `?format=json` / `?format=markdown` | `BookArchive` / `text/markdown` |
| `POST` | `/api/books/import` | `BookArchive` | `201 { book, readerUrl }` |
| `GET` | `/readyz` | 无 | `{ "ready": true }` |
| `GET` | `/`, `/books/{book}`, `/books/{book}/graph`, `/books/{book}/compare` | 无 | 前端页面 |

`GET /readyz` 在 2 秒内检查数据库连接。检查失败时返回 `503` 和 `{ "ready": false }`。

## 类型

```text
MutationResult { revision: number, confirmationRequired: boolean, affectedBranches: Branch[] }

BookArchive {
  formatVersion: "regyre.book.v1"
  book: { id, title, description, baselineBranchId: string, visibility?: "private" | "public" }
  branches: Branch[]
  events: Event[]
  causalEdges: CausalEdge[]
}

Book {
  revision: number
  id, title, description, updatedAt, baselineBranchId: string
  latestAppend: { branchId, branchName, eventId, eventTitle: string } | null
}

Branch {
  id, bookId, name: string
  headEventId, parentBranchId, forkEventId: string | null
  baseline: boolean
  hypothesis: string
}

Source { label: string, url?: string }

Event {
  id, branchId, title, body, kind: string
  predecessorId: string | null
  displayTime?: string
  sources: Source[]
}

CausalEdge {
  sourceEventId, targetEventId, explanation: string
}

BranchHypothesis { branchId, branchName, forkEventId, hypothesis: string }

History {
  revision: number
  branch: Branch
  events: Event[]
  causality: CausalEdge[]
  activeHypotheses: BranchHypothesis[]
}

BranchContext {
  revision: number
  book: Omit<Book, "latestAppend" | "revision">
  branch: Branch
  lineage: Branch[]
  activeHypotheses: BranchHypothesis[]
  snapshotHeadId: string | null
  events: Event[]
  causality: CausalEdge[]
  nextAfterEventId: string | null
  selectedEvent?: Event
}

GraphEdge { sourceEventId, targetEventId: string }

BookGraph {
  book: Book
  branches: Branch[]
  events: Event[]
  predecessors: GraphEdge[]
  causality: CausalEdge[]
}
```

当前事件 `kind` 取值为 `baseline` 或 `speculation`。基线上写入的事件使用 `baseline`，分叉分支上写入的事件使用 `speculation`。

输入和写入结果类型如下。

```text
CreateBookInput { title: string, description?: string }

ForkInput { name, hypothesis, eventId: string }

EventInput {
  title, body: string
  displayTime?: string
  sources: Source[]
}

CausalInput {
  source: { eventId?: string, key?: string }
  targetKey, explanation: string
}

BatchEventInput extends EventInput { key: string }

AppendRequest {
  operationId: string
  expectedRevision: number
  expectedHeadId: string | null
  event?: EventInput
  events?: BatchEventInput[]
  causality?: CausalInput[]
}

AppendResult { event: Event, headEventId: string }

BatchResult {
  events: Event[]
  eventIds: { [key: string]: string }
  headEventId: string
  causality: CausalEdge[]
}
```

单条续写发送 `event`，`events` 必须缺省，`causality` 必须为空。批量续写发送 `events`，并可附 `causality`。`expectedHeadId` 必须存在，空分支使用 `null`。

## 续写语义

续写时将读取结果的 `revision` 作为 `expectedRevision`，并传入同一次读取的分支末尾。整本书共用修订版本，修改史书、分支或事件以及删除分支都会推进版本。追加事件只改变目标分支的末尾，不推进修订版本。冲突时按 `currentRevision` 和 `currentHeadId` 重新读取，核对变化后再决定是否提交。

`operationId` 在分支内唯一。相同操作 ID 与相同载荷的重试返回首次结果。相同操作 ID 搭配不同载荷返回冲突。

批量续写接受 1 至 100 个事件，事件 `key` 在批次内唯一。标题、正文、来源标签、操作 ID 和因果解释去除首尾空白后不得为空。

来源 URL 可以省略。提供时必须使用带主机名的 `http` 或 `https` URL。

因果来源使用可见事件 `eventId` 或更早的批次 `key`。`targetKey` 必须指向本批事件。应用拒绝跨书、兄弟分支独有来源、自环、反向依赖和重复因果。

整批写入、因果边、末尾推进和操作记录在同一事务中完成。失败时全部回滚。

## 上下文分页

`GET /api/books/{book}/branches/{branch}/context` 支持以下查询参数。

| 参数 | 规则 |
| --- | --- |
| `snapshotHeadId` | 可选。必须是当前分支可见历史中的事件。省略时固定到当前末尾。 |
| `expectedRevision` | 续页必填，使用第一页的 `revision`。修订后需从第一页重读。 |
| `afterEventId` | 可选。必须是快照中的事件。提供该参数时必须同时提供 `snapshotHeadId`。 |
| `eventId` | 可选。返回可见事件详情到 `selectedEvent`。 |
| `limit` | 可选。取值为 1 至 200，省略时为 50。 |

分页从根向末尾返回事件。响应中的 `nextAfterEventId` 是下一页游标。没有下一页时该字段为 `null`。

响应中的 `branch.headEventId` 和 `lineage` 末端固定到 `snapshotHeadId`。分页因果边只包含本页或 `selectedEvent` 的目标，来源可以是快照中任一可见事件。

`lineage` 记录分支的创建来源。`activeHypotheses` 按分支创建顺序列出分叉点在可见历史中的假设，覆盖整个快照。分叉点在快照之外时，`branch` 和 `lineage` 中对应的 `hypothesis` 为空字符串。正文接口也返回 `activeHypotheses`，以当前末尾为准。

## 修订与归档

MCP 的 `update_book`、`update_branch`、`update_event`、`delete_branch` 和 `delete_book` 使用对应 HTTP 请求体的字段，并用 `bookId`、`branchId` 和 `eventId` 表示路径中的标识。基线不能设置假设或删除，有子分支的分支必须保留。

共享事件的首次修订返回 `confirmationRequired: true`，此时没有写入。核对 `affectedBranches`，确认后把全部受影响分支 ID 作为 `confirmedBranchIds` 随原请求重提。范围变化时需再次确认。

`export_book` 接受 `bookId` 和 `format`，返回 `{ archive }` 或 `{ markdown }`。`import_book` 接受 `{ archive }`，返回 `{ book, readerUrl }`。导入会重新分配书、分支和事件 ID，并重映射全部引用。新书始终私密，非法引用和环会导致整次导入失败。

## HTTP 错误

错误响应采用以下结构。

```json
{
  "code": "conflict",
  "error": "branch head conflict",
  "currentHeadId": "uuid-or-null",
  "currentRevision": 2
}
```

| 状态 | `code` | 条件 |
| --- | --- | --- |
| `400` | `invalid` | JSON、字段、UUID、数量或分页参数无效。 |
| `401` | `unauthorized` | 回源认证、维护者账密或浏览器会话无效。 |
| `403` | `forbidden` | Host、Origin 或托管客户端类型不符合要求。本机模式的无效 Host 返回纯文本。 |
| `404` | `not_found` | 书、分支或事件不存在。 |
| `409` | `conflict` | 预期末尾或操作载荷冲突。`currentHeadId` 给出当前末尾。 |
| `415` | `invalid` | POST 未使用 `application/json`。 |
| `422` | `outside_history` | 引用不在请求可见的历史或快照中。 |
| `503` | `unavailable` | 服务或数据库暂时不可用。 |

## 托管浏览器会话

向 `/api/session` 发送含 `email` 和 `password` 的 JSON POST 请求。验证成功返回 204 并设置有效期为 30 天的 `__Host-regyre` Cookie。GET 检查当前会话，成功返回 204。DELETE 清除当前浏览器的 Cookie。写入请求需要同源 Origin。

## MCP 传输与会话

MCP 端点使用 Streamable HTTP 和 JSON 响应，路径为 `/mcp`。请求体上限为 64 MiB，工具调用超时为 5 秒，会话超时为 15 分钟。

MCP 会话是临时的。客户端断开或会话超时后，新会话重新发现工具。书、分支和事件状态保存在 PostgreSQL。

## MCP 工具

| 工具 | 输入 | 输出 |
| --- | --- | --- |
| `list_books` | 无 | `{ books: Array<Book & { readerUrl }> }` |
| `create_book` | `title`、可选 `description` | `{ book: Book, readerUrl }` |
| `list_branches` | `bookId` | `{ branches: Branch[] }` |
| `fork_branch` | `bookId`、`parentBranchId`、`eventId`、`name`、`hypothesis` | `{ branch: Branch, readerUrl }` |
| `read_context` | `bookId`、`branchId` 及上下文分页参数 | `BranchContext & { readerUrl }` |
| `append_events` | `bookId`、`branchId`、`operationId`、`expectedRevision`、`expectedHeadId`、`events`、可选 `causality` | `BatchResult & { readerUrl, eventUrls }` |

`read_context` 的 `readerUrl` 指向 `selectedEvent`。未选择事件时指向快照末尾。`append_events` 的 `readerUrl` 指向新末尾，`eventUrls` 以事件 ID 为键。

## MCP 错误

应用错误作为工具结果返回，并设置 `isError: true`。文本内容和结构化内容都包含 `{ code, error }`。冲突结果还包含 `currentHeadId`，空分支冲突时为 `null`。

MCP 错误代码与 HTTP 应用错误一致，包括 `invalid`、`not_found`、`outside_history`、`conflict` 和 `unavailable`。工具参数结构校验失败也返回 `invalid`。

## 相关文档

- [架构](ARCHITECTURE.zh-CN.md)
- [术语表](GLOSSARY.zh-CN.md)
- [使用说明](../../README.md)
