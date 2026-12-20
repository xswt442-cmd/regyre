# regyre HTTP 与 MCP API

[English](API.en.md)

本文定义当前 HTTP 与 MCP 契约。本地默认地址为 `http://127.0.0.1:8080`，托管模式使用配置的公开 HTTPS 地址。安装与启动见 [README](../../README.md)。

## 访问模式与认证

| 调用方 | 读取范围 | 写入范围 | 认证 |
| --- | --- | --- | --- |
| 本地用户 | 全部史书 | 全部操作 | 回环 Host，可选同源 Origin |
| 托管匿名访客 | 公开史书列表、正文、分支、关系图和比较 | 无 | 无 |
| 托管维护者 | 全部史书 | 全部操作，包括公开与撤回 | `__Host-regyre` 会话 Cookie |
| MCP Agent | 全部史书 | 工具允许的读写操作，不能切换可见性 | 托管 Worker 的机器身份和 Go 网关校验 |

本地模式信任同机用户。托管模式的浏览器写请求必须来自配置的公开 HTTPS Origin。MCP 请求可以省略 Origin，提供时同样必须等于公开 Origin。

## HTTP 约定

书、分支和事件 ID 为 UUID 字符串。操作 ID、批次键和分支名去除首尾空白后不能为空。时间为 RFC 3339，展示时间可以保存资料中的自由文本。空集合返回 `[]`。

带 JSON 请求体的 `POST`、`PATCH` 和 `DELETE` 必须使用 `Content-Type: application/json`。JSON 解码拒绝未知字段、缺失必填字段和尾随值。导入与 MCP 请求体上限为 64 MiB，其他 JSON 请求上限为 1 MiB。

常规业务 API 使用 5 秒处理超时，导入与导出请求使用 60 秒处理超时，响应设置 `Cache-Control: no-store`。就绪检查在 2 秒内检查数据库连接。请求体超限返回 `413 payload_too_large`，登录限流或全局退避期间返回 `429 rate_limited`。

## 会话

托管模式下，向 `/api/session` 发送包含 `email` 和 `password` 的 JSON `POST`。成功返回 `204 No Content`，并设置有效期为 30 天的 `__Host-regyre` Cookie。Cookie 使用 `Path=/`、`Secure`、`HttpOnly` 和 `SameSite=Lax`，不设置 Domain。

`GET /api/session` 在托管模式返回 `204` 或 `401`。`DELETE /api/session` 在携带有效维护者会话时会轮换服务端会话 `epoch`（使同一维护者在其他设备或浏览器上的旧会话同时失效），并清除当前浏览器 Cookie 后返回 `204`。登录和退出要求浏览器写入场景所需的同源 Origin。读取会话可以省略 Origin，提供时必须与公开 Origin 相同。

本地模式的 `GET /api/session` 返回 `200` 和以下对象。其他会话方法在本地模式没有登录用途。

```json
{ "mode": "local", "authenticated": true }
```

## HTTP 路由

| 方法 | 路径 | 请求 | 成功响应 |
| --- | --- | --- | --- |
| `GET` | `/api/session` | 无 | 本地会话对象，或托管模式 `204` |
| `POST` | `/api/session` | `email, password` | 托管模式 `204` 并设置 Cookie |
| `DELETE` | `/api/session` | 无 | 托管模式 `204` 并清除 Cookie |
| `GET` | `/api/books` | 无 | `{ "books": Book[] }` |
| `POST` | `/api/books` | `CreateBookInput` | `201 Book` |
| `GET` | `/api/books/{book}` | 无 | `Book` |
| `GET` | `/api/books/{book}/graph` | 无 | `BookGraph` |
| `GET` | `/api/books/{book}/branches` | 无 | `{ "branches": Branch[] }` |
| `GET` | `/api/books/{book}/branches/{branch}` | 无 | `History` |
| `GET` | `/api/books/{book}/branches/{branch}/context` | 查询参数 | `BranchContext` |
| `POST` | `/api/books/{book}/branches/{branch}/events` | `AppendRequest` | `201 AppendResult` 或 `BatchResult` |
| `POST` | `/api/books/{book}/branches/{branch}/forks` | `ForkInput`（可选 `expectedRevision`） | `201 Branch` |
| `PATCH` | `/api/books/{book}` | `BookEdit` | `MutationResult` |
| `PATCH` | `/api/books/{book}/branches/{branch}` | `BranchEdit` | `MutationResult` |
| `PATCH` | `/api/books/{book}/branches/{branch}/events/{event}` | `EventEdit` | `MutationResult` |
| `DELETE` | `/api/books/{book}/branches/{branch}` | `DeleteBranchInput` | `MutationResult` |
| `DELETE` | `/api/books/{book}` | `DeleteBookInput` | `MutationResult` |
| `GET` | `/api/books/{book}/export` | `?format=json` 或 `markdown` | `BookArchive` 或 `text/markdown` |
| `POST` | `/api/books/import` | `BookArchive` | `201 { book, readerUrl }` |
| `GET` | `/readyz` | 无 | `{ "ready": true }` |

本地模式还提供 `/`、`/books/{book}`、`/books/{book}/graph` 和 `/books/{book}/compare` 的静态页面。托管模式由 Worker 提供这些页面。

## 类型

```text
MutationResult {
  revision: number
  confirmationRequired: boolean
  affectedBranches: Branch[]
}

Book {
  revision: number
  changeVersion: number
  id, title, description, updatedAt, baselineBranchId: string
  visibility: "private" | "public"
  latestAppend: {
    branchId, branchName, eventId, eventTitle: string
  } | null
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

BranchHypothesis {
  branchId, branchName, forkEventId, hypothesis: string
}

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

BookGraph {
  book: Book
  branches: Branch[]
  events: Event[]
  predecessors: { sourceEventId, targetEventId: string }[]
  causality: CausalEdge[]
}
```

`event.kind` 取值为 `baseline` 或 `speculation`。基线分支写入的事件使用 `baseline`，子分支写入的事件使用 `speculation`。共享事件保留首次写入分支和原类型。

输入与写入结果如下。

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

BookEdit {
  title, description: string
  visibility?: "private" | "public"
  expectedRevision: number
}

BranchEdit {
  name, hypothesis: string
  expectedRevision: number
  expectedHeadId: string | null
}

EventEdit {
  event: EventInput
  expectedRevision: number
  expectedHeadId: string | null
  confirmedBranchIds?: string[]
}

DeleteBranchInput {
  confirm: true
  expectedRevision: number
  expectedHeadId: string | null
}

DeleteBookInput { confirm: true, expectedRevision: number, expectedChangeVersion: number }

BookArchive {
  formatVersion: "regyre.book.v1"
  book: {
    id, title, description, baselineBranchId: string
    visibility?: "private" | "public"
  }
  branches: Branch[]
  events: Event[]
  causalEdges: CausalEdge[]
}
```

单条续写提供 `event`，省略 `events`，且不提供因果边。批量续写提供 1 至 100 个 `events`，可以附带 `causality`。空分支的 `expectedHeadId` 为 `null`。

## 修订与冲突

全书内容版本 `revision` 从 1 开始。修改史书、分支或事件以及删除分支会推进 `revision`，追加和分叉不推进该值，以便阅读与分页快照保持稳定。变更版本 `changeVersion` 同样从 1 开始，会在每次史书、分支、事件修改以及追加、分叉和删分支后推进。删除整部史书（`DELETE /api/books/{book}` 与 `delete_book`）必须同时提供 `Book` 或 `BranchContext.book` 中返回的 `expectedRevision` 与 `expectedChangeVersion`。

修改共享事件时，首次请求返回 `confirmationRequired: true`、当前 `revision` 和完整 `affectedBranches`，此时不写入。调用方核对后，将同一集合的分支 ID 作为 `confirmedBranchIds` 重提。集合变化时服务端再次返回确认结果。

冲突响应包含当前修订版本和当前末尾；整书删除等涉及变更版本的冲突还会返回 `currentChangeVersion`。客户端应保留草稿，重新读取后再提交。相同操作 ID 和相同载荷（按规范化后比较）的重试返回首次结果，相同操作 ID 搭配不同载荷返回 `409 conflict`。

基线分支不能设置假设或删除。子分支必须保留非空假设。存在子分支或其他依赖时不能删除父分支。删除史书会级联清理分支、事件、来源、因果边和操作记录。

## 可见性与匿名只读

史书 `visibility` 默认为 `private`。维护者通过 `PATCH /api/books/{book}` 切换为 `public` 或撤回为 `private`。

托管匿名访客的 `GET /api/books` 只返回公开史书。匿名访客可以读取公开史书的详情、分支、正文、上下文、关系图和比较数据。

匿名访客访问私密史书、缺失史书或对应深链时得到相同的 `404 not_found`。匿名写请求、修订、删除、分叉、导入和导出得到 `401 unauthorized`。网关 Host、Origin 或客户端类型不匹配时得到 `403 forbidden`。

本地模式没有匿名只读边界，所有史书都可见且可写。

## 续写语义

续写使用同一次读取返回的 `revision` 和分支末尾。应用在同一事务内比较这两个值，然后写入全部事件、来源、因果边、新末尾和操作结果。

来源 URL 可以省略。提供时必须使用带主机名的 `http` 或 `https` URL。标题、正文、来源标签、操作 ID 和因果解释去除首尾空白后不能为空。

批次 `key` 在批次内唯一。单次批次最多包含 100 条事件和 500 条因果边，每条事件最多包含 50 条来源。因果来源使用快照中可见的 `eventId` 或本批更早的 `key`。`targetKey` 必须指向本批事件。应用拒绝跨书来源、快照外来源、自环、反向依赖和重复因果边。

文本长度上限按 Unicode 字符数计算：标题、操作 ID、批次键、展示时间和来源标签最多 500，来源 URL 最多 2048，因果解释最多 4000，事件正文最多 200000。

整批失败时全部回滚。成功结果包含稳定事件 ID、新末尾和实际写入的因果边。

## 上下文分页

`GET /api/books/{book}/branches/{branch}/context` 接受以下查询参数。

| 参数 | 规则 |
| --- | --- |
| `snapshotHeadId` | 可选。必须是当前分支可见历史中的事件。省略时固定到当前末尾。 |
| `expectedRevision` | 使用游标时必填。值为第一页返回的 `revision`。 |
| `afterEventId` | 可选。必须是快照中的事件，并与 `snapshotHeadId` 同时提供。 |
| `eventId` | 可选。返回可见事件详情到 `selectedEvent`。 |
| `limit` | 可选。取值为 1 至 200，默认 50。 |

事件按根到末尾返回。`nextAfterEventId` 是下一页游标，没有下一页时为 `null`。响应中的分支末尾和谱系末端固定到 `snapshotHeadId`。

`lineage` 记录从基线到当前分支的谱系。`activeHypotheses` 列出分叉点位于快照内的假设。正文接口返回同一组生效假设，并以当前末尾为准。

## 导入与导出

`GET /api/books/{book}/export?format=json` 返回原始 `BookArchive`。`format=markdown` 返回 UTF-8 `text/markdown`。

`POST /api/books/import` 接受原始 `BookArchive`。导入校验格式版本、字段、规模上限（最多 500 条分支、20000 条事件和 50000 条因果边）、UUID、引用、唯一基线、前驱无环、因果无环、分支末尾和可见性。HTTP 与 MCP 的导入输入已统一为可省略 `book.description` 与 `branches[].hypothesis`；接口响应仍返回完整字符串字段。任一错误都会回滚整次导入。

导入会为书、分支和事件分配新 ID，并重映射全部引用。响应返回新书和相对阅读链接。归档中的 `visibility` 可以是 `private` 或 `public`，导入后的新书始终为 `private`。

## 阅读链接

正文链接使用 `/books/{book}?branch={branch}&event={event}`。关系图使用 `/books/{book}/graph?branch={branch}&event={event}`。比较页使用 `/books/{book}/compare?anchor={event}&left={branch}&right={branch}`。

正文页遇到不存在的分支时打开基线，并显示提示。事件不属于当前分支时定位当前末尾。关系图根据事件所属分支调整选择。

托管 Worker 在返回史书页面之前检查该书对当前访问者是否可见。私密书或缺失书的深链返回 `404` 页面响应，前端随后显示未找到状态。

## 错误

HTTP 错误采用以下结构。

```json
{
  "code": "conflict",
  "error": "branch head conflict",
  "currentRevision": 2,
  "currentChangeVersion": 5,
  "currentHeadId": "uuid-or-null"
}
```

| 状态 | `code` | 条件 |
| --- | --- | --- |
| `400` | `invalid` | JSON、字段、UUID、数量、归档或分页参数无效。 |
| `401` | `unauthorized` | 维护者会话、账密或回源认证无效，或匿名请求尝试写入。 |
| `403` | `forbidden` | Host、Origin、网关客户端类型或访问来源不允许。 |
| `404` | `not_found` | 史书、分支或事件不存在，或匿名请求读取私密史书。 |
| `409` | `conflict` | 修订版本、分支末尾、操作载荷或删除依赖冲突。 |
| `413` | `payload_too_large` | 请求体体积超出服务端限制（常规 JSON 为 1 MiB，导入与 MCP 为 64 MiB）。 |
| `415` | `invalid` | JSON 请求体未使用 `application/json`。 |
| `422` | `outside_history` | 引用不在请求可见的历史或快照中。 |
| `429` | `rate_limited` | 触发登录单 IP 限流或全局滑动窗口退避。 |
| `503` | `unavailable` | 服务或数据库暂时不可用。 |

## MCP 传输

MCP 使用 Streamable HTTP 和 JSON 响应，路径为 `/mcp`。请求体上限为 64 MiB，工具调用超时为 5 秒，服务端会话超时为 15 分钟。

MCP 会话是临时的。客户端断开或会话超时后，新会话重新发现工具。书、分支、事件和追加操作保存在 SQLite 或 PostgreSQL。

MCP 返回绝对阅读链接。本地链接使用实际监听地址，托管链接使用 `REGYRE_PUBLIC_ORIGIN`。

## MCP 工具

| 工具 | 输入 | 输出 |
| --- | --- | --- |
| `list_books` | 无 | `{ books: Array<Book & { readerUrl }> }` |
| `create_book` | `title`、可选 `description` | `{ book, readerUrl }` |
| `list_branches` | `bookId` | `{ branches: Branch[] }` |
| `fork_branch` | `bookId, parentBranchId, eventId, name, hypothesis, expectedRevision?` | `{ branch, readerUrl }` |
| `read_context` | `bookId, branchId` 及分页参数 | `BranchContext & { readerUrl }` |
| `append_events` | `bookId, branchId, operationId, expectedRevision, expectedHeadId, events, causality?` | `BatchResult & { readerUrl, eventUrls }` |
| `update_book` | `bookId, title, description, expectedRevision` | `MutationResult` |
| `update_branch` | `bookId, branchId, name, hypothesis, expectedRevision, expectedHeadId` | `MutationResult` |
| `update_event` | `bookId, branchId, eventId, event, expectedRevision, expectedHeadId, confirmedBranchIds?` | `MutationResult` |
| `delete_branch` | `bookId, branchId, confirm, expectedRevision, expectedHeadId` | `MutationResult` |
| `delete_book` | `bookId, confirm, expectedRevision, expectedChangeVersion` | `MutationResult` |
| `export_book` | `bookId, format` | `{ archive }` 或 `{ markdown }` |
| `import_book` | `archive` | `{ book, readerUrl }` |

`read_context` 的 `readerUrl` 指向 `selectedEvent`，未选择事件时指向快照末尾。`append_events` 的 `readerUrl` 指向新末尾，`eventUrls` 以事件 ID 为键。

## MCP 可见性约束

`update_book` 的输入 schema 不包含 `visibility`。Agent 可以修改标题和介绍，但不能公开或撤回史书。传入未声明的 `visibility` 字段会得到 `invalid`。

`import_book` 可以读取归档中的 `visibility`，但新书始终以 `private` 创建。Agent 不能通过导入代替维护者确认公开。

## MCP 错误

应用错误作为工具结果返回，并设置 `isError: true`。文本内容和结构化内容都包含 `{ code, error }`。冲突还包含 `currentRevision`、`currentHeadId` 以及存在时的 `currentChangeVersion`。

错误代码包括 `invalid`、`not_found`、`outside_history`、`conflict` 和 `unavailable`。工具参数结构校验失败也返回 `invalid`。

## 相关文档

- [架构](ARCHITECTURE.zh-CN.md)
- [部署](DEPLOYMENT.zh-CN.md)
- [术语表](GLOSSARY.zh-CN.md)
- [使用说明](../../README.md)
