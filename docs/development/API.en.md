# regyre HTTP and MCP API

[简体中文](API.zh-CN.md)

This document defines the current HTTP and MCP contracts. The local default address is `http://127.0.0.1:8080`, and hosted mode uses the configured public HTTPS origin. See the [README](../../README.en.md) for installation and startup.

## Access modes and authentication

| Caller | Read scope | Write scope | Authentication |
| --- | --- | --- | --- |
| Local user | Every book | Every operation | Loopback Host and optional same-origin Origin |
| Hosted anonymous visitor | Public book list, reader, branches, graph, and comparison | None | None |
| Hosted maintainer | Every book | Every operation, including publication and retraction | `__Host-regyre` session cookie |
| MCP agent | Every book | Operations allowed by tools, with no visibility changes | Hosted Worker machine identity and Go gateway checks |

Local mode trusts users on the same machine. In hosted mode, browser writes must come from the configured public HTTPS Origin. MCP requests may omit Origin. When present, it must also equal the public Origin.

## HTTP conventions

Book, branch, and event IDs are UUID strings. Operation IDs, batch keys, and branch names cannot be blank after trimming surrounding whitespace. Times use RFC 3339. Display time may contain free-form text copied from a source. Empty collections return `[]`.

`POST`, `PATCH`, and `DELETE` requests with JSON bodies must use `Content-Type: application/json`. JSON decoding rejects unknown fields, missing required fields, and trailing values. Import and MCP bodies accept up to 64 MiB. Other JSON requests accept up to 1 MiB.

Regular business API requests use a 5-second timeout, while import and export requests use a 60-second timeout; responses set `Cache-Control: no-store`. Readiness checks test the database within 2 seconds. Oversized request bodies return `413 payload_too_large`, and login rate-limit or global backoff rejections return `429 rate_limited`.

## Sessions

In hosted mode, send a JSON `POST` containing `email` and `password` to `/api/session`. Success returns `204 No Content` and sets a 30-day `__Host-regyre` cookie. The cookie uses `Path=/`, `Secure`, `HttpOnly`, and `SameSite=Lax`, with no Domain.

`GET /api/session` returns `204` or `401` in hosted mode. When called with a valid maintainer session, `DELETE /api/session` rotates the server-side session `epoch` (invalidating existing sessions on other devices or browsers), clears the current browser cookie, and returns `204`. Login and logout require the same-origin Origin used by browser writes. A session read may omit Origin, and a supplied Origin must equal the public Origin.

In local mode, `GET /api/session` returns `200` with the following object. Other session methods have no login purpose in local mode.

```json
{ "mode": "local", "authenticated": true }
```

## HTTP routes

| Method | Path | Request | Success response |
| --- | --- | --- | --- |
| `GET` | `/api/session` | None | Local session object or hosted `204` |
| `POST` | `/api/session` | `email, password` | Hosted `204` with cookie |
| `DELETE` | `/api/session` | None | Hosted `204` with cookie cleared |
| `GET` | `/api/books` | None | `{ "books": Book[] }` |
| `POST` | `/api/books` | `CreateBookInput` | `201 Book` |
| `GET` | `/api/books/{book}` | None | `Book` |
| `GET` | `/api/books/{book}/graph` | None | `BookGraph` |
| `GET` | `/api/books/{book}/branches` | None | `{ "branches": Branch[] }` |
| `GET` | `/api/books/{book}/branches/{branch}` | None | `History` |
| `GET` | `/api/books/{book}/branches/{branch}/context` | Query parameters | `BranchContext` |
| `POST` | `/api/books/{book}/branches/{branch}/events` | `AppendRequest` | `201 AppendResult` or `BatchResult` |
| `POST` | `/api/books/{book}/branches/{branch}/forks` | `ForkInput` (optional `expectedRevision`) | `201 Branch` |
| `PATCH` | `/api/books/{book}` | `BookEdit` | `MutationResult` |
| `PATCH` | `/api/books/{book}/branches/{branch}` | `BranchEdit` | `MutationResult` |
| `PATCH` | `/api/books/{book}/branches/{branch}/events/{event}` | `EventEdit` | `MutationResult` |
| `DELETE` | `/api/books/{book}/branches/{branch}` | `DeleteBranchInput` | `MutationResult` |
| `DELETE` | `/api/books/{book}` | `DeleteBookInput` | `MutationResult` |
| `GET` | `/api/books/{book}/export` | `?format=json` or `markdown` | `BookArchive` or `text/markdown` |
| `POST` | `/api/books/import` | `BookArchive` | `201 { book, readerUrl }` |
| `GET` | `/readyz` | None | `{ "ready": true }` |

Local mode also serves static pages at `/`, `/books/{book}`, `/books/{book}/graph`, and `/books/{book}/compare`. In hosted mode, the Worker serves these pages.

## Types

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

`event.kind` is `baseline` or `speculation`. Events written on the baseline use `baseline`, and events written on child branches use `speculation`. A shared event keeps its first-writing branch and original kind.

Inputs and write results follow.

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

A single append supplies `event`, omits `events`, and supplies no causal links. A batch append supplies 1 to 100 `events` and may include `causality`. An empty branch uses `null` for `expectedHeadId`.

## Revisions and conflicts

The book-wide `revision` starts at 1. Editing a book, branch, or event and deleting a branch advance `revision`. Appending and forking do not advance `revision` so readers keep stable pagination cursors. A separate `changeVersion` also starts at 1 and advances on every write to a book, including appends, forks, edits, and branch deletions. Deleting an entire book (`DELETE /api/books/{book}` and `delete_book`) requires both `expectedRevision` and `expectedChangeVersion` from `Book` or `BranchContext.book`.

When an edit affects a shared event, the first request returns `confirmationRequired: true`, the current `revision`, and the complete `affectedBranches` without writing. After review, repeat the request with the exact branch IDs in `confirmedBranchIds`. If the set changes, the server returns another confirmation result.

A conflict response contains the current revision and head, plus `currentChangeVersion` when applicable (such as stale book deletion). The client should keep its draft and read again before submitting. The same operation ID with the same normalized payload returns the first result. The same operation ID with a different payload returns `409 conflict`.

The baseline branch cannot have a hypothesis or be deleted. A child branch must keep a nonblank hypothesis. A branch with children or other dependencies cannot be deleted. Deleting a book cascades through branches, events, sources, causal edges, and operation records.

## Visibility and anonymous reads

Book `visibility` defaults to `private`. The maintainer uses `PATCH /api/books/{book}` to set it to `public` or retract it to `private`.

In hosted mode, anonymous `GET /api/books` returns public books only. Anonymous visitors can read a public book's detail, branches, reader history, context, graph, and comparison data.

An anonymous request for a private book, a missing book, or its deep link receives the same `404 not_found` response. Anonymous writes, revisions, deletions, forks, imports, and exports receive `401 unauthorized`. A gateway Host, Origin, or client type mismatch receives `403 forbidden`.

Local mode has no anonymous read boundary. Every book is visible and writable.

## Append semantics

An append uses the `revision` and branch head returned by the same read. The application compares both in one transaction before writing all events, sources, causal edges, the new head, and the operation result.

Source URLs are optional. A supplied URL must use `http` or `https` and include a hostname. Titles, bodies, source labels, operation IDs, and causal explanations cannot be blank after trimming surrounding whitespace.

Batch `key` values are unique within the batch. A batch accepts at most 100 events and 500 causal links, and each event accepts at most 50 sources. A causal source uses a visible snapshot `eventId` or an earlier `key` in the same batch. `targetKey` must name a batch event. The application rejects cross-book sources, sources outside the snapshot, self-links, reverse dependencies, and duplicate causal links.

Text length limits are counted in Unicode characters: titles, operation IDs, batch keys, display times, and source labels allow up to 500, source URLs up to 2048, causal explanations up to 4000, and event bodies up to 200000.

Any batch failure rolls back every write. A successful result contains stable event IDs, the new head, and the causal edges actually written.

## Context pagination

`GET /api/books/{book}/branches/{branch}/context` accepts these query parameters.

| Parameter | Rule |
| --- | --- |
| `snapshotHeadId` | Optional. Must be an event in the branch's visible history. The current head is used when omitted. |
| `expectedRevision` | Required with a cursor. Use the `revision` returned by the first page. |
| `afterEventId` | Optional. Must belong to the snapshot and be supplied with `snapshotHeadId`. |
| `eventId` | Optional. Returns a visible event as `selectedEvent`. |
| `limit` | Optional. Range 1 to 200. Defaults to 50. |

Events return from root to head. `nextAfterEventId` is the next-page cursor and is `null` when no page remains. The returned branch head and final lineage entry are pinned to `snapshotHeadId`.

`lineage` records the branch chain from the baseline to the current branch. `activeHypotheses` lists hypotheses whose fork points are in the snapshot. The history endpoint returns the same active set, based on the current head.

## Import and export

`GET /api/books/{book}/export?format=json` returns the raw `BookArchive`. `format=markdown` returns UTF-8 `text/markdown`.

`POST /api/books/import` accepts a raw `BookArchive`. Import validates the format version, fields, scale limits (at most 500 branches, 20000 events, and 50000 causal links), UUIDs, references, single baseline, acyclic predecessors, acyclic causality, branch heads, and visibility. Both HTTP and MCP import inputs treat `book.description` and `branches[].hypothesis` as optional, while API responses still include those string fields. Any error rolls back the entire import.

Import assigns new book, branch, and event IDs and remaps every reference. The response returns the new book and a relative reader link. The archive `visibility` may be `private` or `public`, and the imported book is always `private`.

## Reader links

Reader links use `/books/{book}?branch={branch}&event={event}`. Graph links use `/books/{book}/graph?branch={branch}&event={event}`. Comparison links use `/books/{book}/compare?anchor={event}&left={branch}&right={branch}`.

When a reader link names a missing branch, the reader opens the baseline and reports the change. An event outside the selected branch moves the reader to the current head. The graph adjusts its selection to the event's branch.

The hosted Worker checks book visibility before serving a book page. A private or missing book deep link returns a `404` page response, and the frontend then displays its not-found state.

## Errors

HTTP errors use the following structure.

```json
{
  "code": "conflict",
  "error": "branch head conflict",
  "currentRevision": 2,
  "currentChangeVersion": 5,
  "currentHeadId": "uuid-or-null"
}
```

| Status | `code` | Condition |
| --- | --- | --- |
| `400` | `invalid` | Invalid JSON, field, UUID, count, archive, or pagination parameter. |
| `401` | `unauthorized` | Invalid maintainer session, credentials, or origin authentication, or an anonymous write. |
| `403` | `forbidden` | Disallowed Host, Origin, gateway client type, or access source. |
| `404` | `not_found` | Missing book, branch, or event, or an anonymous read of a private book. |
| `409` | `conflict` | Revision, branch head, operation payload, or deletion dependency conflict. |
| `413` | `payload_too_large` | Request body exceeds the server limit (1 MiB for regular JSON; 64 MiB for import and MCP). |
| `415` | `invalid` | A JSON body does not use `application/json`. |
| `422` | `outside_history` | A reference is outside the requested visible history or snapshot. |
| `429` | `rate_limited` | Triggered per-IP login rate limiting or global sliding-window backoff. |
| `503` | `unavailable` | The service or database is temporarily unavailable. |

## MCP transport

MCP uses Streamable HTTP with JSON responses at `/mcp`. Request bodies accept up to 64 MiB, tool calls time out after 5 seconds, and server sessions time out after 15 minutes.

MCP sessions are temporary. After a disconnect or session timeout, a new session discovers the tools again. Books, branches, events, and append operations remain in SQLite or PostgreSQL.

MCP returns absolute reader links. Local links use the actual listening address, and hosted links use `REGYRE_PUBLIC_ORIGIN`.

## MCP tools

| Tool | Input | Output |
| --- | --- | --- |
| `list_books` | None | `{ books: Array<Book & { readerUrl }> }` |
| `create_book` | `title`, optional `description` | `{ book, readerUrl }` |
| `list_branches` | `bookId` | `{ branches: Branch[] }` |
| `fork_branch` | `bookId, parentBranchId, eventId, name, hypothesis, expectedRevision?` | `{ branch, readerUrl }` |
| `read_context` | `bookId, branchId`, and pagination parameters | `BranchContext & { readerUrl }` |
| `append_events` | `bookId, branchId, operationId, expectedRevision, expectedHeadId, events, causality?` | `BatchResult & { readerUrl, eventUrls }` |
| `update_book` | `bookId, title, description, expectedRevision` | `MutationResult` |
| `update_branch` | `bookId, branchId, name, hypothesis, expectedRevision, expectedHeadId` | `MutationResult` |
| `update_event` | `bookId, branchId, eventId, event, expectedRevision, expectedHeadId, confirmedBranchIds?` | `MutationResult` |
| `delete_branch` | `bookId, branchId, confirm, expectedRevision, expectedHeadId` | `MutationResult` |
| `delete_book` | `bookId, confirm, expectedRevision, expectedChangeVersion` | `MutationResult` |
| `export_book` | `bookId, format` | `{ archive }` or `{ markdown }` |
| `import_book` | `archive` | `{ book, readerUrl }` |

The `read_context` `readerUrl` points to `selectedEvent`, or the snapshot head when no event is selected. The `append_events` `readerUrl` points to the new head, and `eventUrls` is keyed by event ID.

## MCP visibility constraints

The `update_book` input schema has no `visibility` field. An agent can update the title and description but cannot publish or retract a book. Supplying the undeclared `visibility` field returns `invalid`.

`import_book` can read `visibility` from an archive, but it always creates a private book. An agent cannot use import to replace the maintainer's publication decision.

## MCP errors

Application errors are returned as tool results with `isError: true`. Both text and structured content contain `{ code, error }`. Conflicts also contain `currentRevision`, `currentHeadId`, and `currentChangeVersion` when present.

Error codes are `invalid`, `not_found`, `outside_history`, `conflict`, and `unavailable`. Tool argument schema validation failures also return `invalid`.

## Related documentation

- [Architecture](ARCHITECTURE.en.md)
- [Deployment](DEPLOYMENT.en.md)
- [Glossary](GLOSSARY.en.md)
- [Usage guide](../../README.en.md)
