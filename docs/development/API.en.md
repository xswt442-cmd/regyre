# regyre HTTP and MCP API

[简体中文](API.zh-CN.md)

This document defines the current HTTP and MCP contracts. The default service address is `http://127.0.0.1:8080`, and the actual address comes from the listening configuration. See the [README](../../README.en.md) for installation, startup, and MCP client examples.

## Scope

The HTTP API provides the bookshelf, chronicle, graph, fork, append, and context operations. MCP tools discover and create books, discover branches, fork, read context, and append. They return reader links that open directly in a browser.

Book, branch, and event IDs are UUID strings. Caller-generated operation IDs and temporary batch keys are nonempty strings. JSON times use RFC 3339. Empty lists return empty arrays.

## Local access and security

The service listens on a loopback IP. Every request uses `localhost` or a loopback IP in the Host header. Origin is optional for `/api/` and `/mcp`. When present, it must be a single header with the value `http://` followed by the request Host.

The Host and Origin rules above apply to local mode. Hosted mode requires an authenticated gateway and the client type for the route. Browser writes require the configured public HTTPS Origin. MCP clients may omit Origin. See [private hosting configuration](DEPLOYMENT.en.md).

POST requests must use `Content-Type: application/json`. JSON decoding rejects unknown fields and trailing values. Archive imports and MCP requests accept up to 64 MiB. Other JSON requests accept up to 1 MiB. The application timeout is 5 seconds.

## IDs and reader links

Book, branch, and event IDs are durable and stable. Reader links have this form.

```text
/books/{book}?branch={branch}&event={event}
```

Graph links have this form.

```text
/books/{book}/graph?branch={branch}&event={event}
```

Comparison links use `/books/{book}/compare?anchor={event}&left={branch}&right={branch}`. Both branches must belong to the same book, with shared history ending at the selected event.

`event` can identify a shared ancestor in the selected branch. The reader reports an invalid branch and opens the baseline. It reports an event outside the selected branch and moves to the current head. The graph adjusts its selection to the branch that owns the event.

MCP `readerUrl` and `eventUrls` point to the reader. Local links use the actual listening address, and hosted links use the configured public HTTPS origin.

## HTTP conventions

API responses use JSON except for Markdown downloads. Book creation, forks, and appends return `201 Created`. Reads return `200 OK`.

API responses set `Cache-Control: no-store`. Unknown JSON fields, missing required fields, and invalid UUIDs return `invalid`.

## HTTP routes

| Method | Path | Request | Success response |
| --- | --- | --- | --- |
| `GET` | `/api/books` | None | `{ "books": Book[] }` |
| `POST` | `/api/books` | `CreateBookInput` | `Book` |
| `GET` | `/api/books/{book}` | None | `Book` |
| `GET` | `/api/books/{book}/graph` | None | `BookGraph` |
| `GET` | `/api/books/{book}/branches` | None | `{ "branches": Branch[] }` |
| `GET` | `/api/books/{book}/branches/{branch}` | None | `History` |
| `POST` | `/api/books/{book}/branches/{branch}/events` | `AppendRequest` | `AppendResult` or `BatchResult` |
| `POST` | `/api/books/{book}/branches/{branch}/forks` | `ForkInput` | `Branch` |
| `GET` | `/api/books/{book}/branches/{branch}/context` | Query parameters | `BranchContext` |
| `PATCH` | `/api/books/{book}` | `title, description, expectedRevision` | `MutationResult` |
| `PATCH` | `/api/books/{book}/branches/{branch}` | `name, hypothesis, expectedRevision, expectedHeadId` | `MutationResult` |
| `PATCH` | `/api/books/{book}/branches/{branch}/events/{event}` | `event: EventInput, expectedRevision, expectedHeadId, confirmedBranchIds?: string[]` | `MutationResult` |
| `DELETE` | `/api/books/{book}/branches/{branch}` | `confirm: true, expectedRevision, expectedHeadId` | `MutationResult` |
| `DELETE` | `/api/books/{book}` | `confirm: true, expectedRevision` | `MutationResult` |
| `GET` | `/api/books/{book}/export` | `?format=json` / `?format=markdown` | `BookArchive` / `text/markdown` |
| `POST` | `/api/books/import` | `BookArchive` | `201 { book, readerUrl }` |
| `GET` | `/readyz` | None | `{ "ready": true }` |
| `GET` | `/`, `/books/{book}`, `/books/{book}/graph`, `/books/{book}/compare` | None | Frontend page |

`GET /readyz` checks the database connection within 2 seconds. A failed check returns `503` and `{ "ready": false }`.

## Types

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

An event `kind` is currently `baseline` or `speculation`. Events written on the baseline use `baseline`, and events written on a forked branch use `speculation`.

Input and write result types are listed below.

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

A single append sends `event`, omits `events`, and supplies no causal links. A batch append sends `events` and may include `causality`. `expectedHeadId` must be present, and an empty branch uses `null`.

## Append semantics

Send the `revision` from the read as `expectedRevision` along with the branch head from the same read. Editing a book, branch or event and deleting a branch advance the book-wide revision. Appending advances the target head without changing the revision. On conflict, use `currentRevision` and `currentHeadId` to re-read and review the changes before deciding whether to submit.

`operationId` is unique within a branch. Retrying the same operation ID with the same payload returns the first result. Reusing the operation ID with a different payload returns a conflict.

A batch accepts 1 to 100 events, and event `key` values are unique within the batch. Operation IDs, event titles, bodies, source labels, and causal explanations cannot be blank after trimming surrounding whitespace.

Source URLs are optional. A supplied URL must use `http` or `https` and include a hostname.

A causal source uses a visible event `eventId` or an earlier batch `key`. `targetKey` must name an event in the same batch. The application rejects cross-book sources, sibling-only sources, self-links, reverse dependencies, and duplicate causal links.

The batch writes events, causal links, the new head, and the operation record in one transaction. Any failure rolls back the entire operation.

## Context pagination

`GET /api/books/{book}/branches/{branch}/context` accepts these query parameters.

| Parameter | Rule |
| --- | --- |
| `snapshotHeadId` | Optional. Must be an event in the branch's visible history. The current head is used when omitted. |
| `expectedRevision` | Required with a cursor. Use the first page’s `revision` and restart pagination after an edit. |
| `afterEventId` | Optional. Must belong to the snapshot. Supplying it also requires `snapshotHeadId`. |
| `eventId` | Optional. Returns a visible event as `selectedEvent`. |
| `limit` | Optional. Range 1 to 200. Defaults to 50. |

Pages return events from root to head. `nextAfterEventId` is the cursor for the next page and is `null` when no page remains.

The returned `branch.headEventId` and final `lineage` entry are pinned to `snapshotHeadId`. Paginated causal links have targets in the page or `selectedEvent`. A source can be any visible event in the snapshot.

`lineage` records how the branch was created. `activeHypotheses` lists hypotheses whose fork points are visible anywhere in the snapshot, in branch creation order. For fork points outside the snapshot, the corresponding `hypothesis` in `branch` and `lineage` is an empty string. The history endpoint also returns `activeHypotheses`, using the current head.

## Editing and archives

MCP tools `update_book`, `update_branch`, `update_event`, `delete_branch` and `delete_book` take the corresponding HTTP body fields plus the applicable path identifiers as `bookId`, `branchId` and `eventId`. The baseline cannot have a hypothesis or be deleted. Branches with children cannot be deleted.

A shared edit returns `confirmationRequired: true` without writing. Review `affectedBranches`, then repeat the request with all affected IDs in `confirmedBranchIds` after confirmation. Confirm again if the set changes.

`export_book` takes `bookId` and `format` and returns `{ archive }` or `{ markdown }`. Pass `{ archive }` to `import_book` to receive `{ book, readerUrl }`. Import allocates new book, branch and event IDs and remaps every reference. The new book is always private. Invalid references and cycles reject the entire import.

## HTTP errors

Error responses use this structure.

```json
{
  "code": "conflict",
  "error": "branch head conflict",
  "currentHeadId": "uuid-or-null",
  "currentRevision": 2
}
```

| Status | `code` | Condition |
| --- | --- | --- |
| `400` | `invalid` | Invalid JSON, field, UUID, count, or pagination parameter. |
| `401` | `unauthorized` | Invalid gateway authentication, owner credentials, or browser session. |
| `403` | `forbidden` | Host, Origin, or hosted client type is invalid. An invalid Host returns plain text in local mode. |
| `404` | `not_found` | The book, branch, or event does not exist. |
| `409` | `conflict` | The expected head or operation payload conflicts. `currentHeadId` gives the current head. |
| `415` | `invalid` | A POST does not use `application/json`. |
| `422` | `outside_history` | A reference is outside the requested visible history or snapshot. |
| `503` | `unavailable` | The service or database is temporarily unavailable. |

## Hosted browser sessions

POST JSON containing `email` and `password` to `/api/session`. Success returns 204 and sets the `__Host-regyre` cookie for 30 days. GET checks the current session and returns 204 on success. DELETE clears the browser cookie. Writes require a matching Origin.

## MCP transport and sessions

The MCP endpoint uses Streamable HTTP with JSON responses at `/mcp`. Request bodies are limited to 64 MiB, tool calls time out after 5 seconds, and sessions time out after 15 minutes.

MCP sessions are temporary. After a disconnect or session timeout, a new session discovers the tools again. Books, branches, and events remain in PostgreSQL.

## MCP tools

| Tool | Input | Output |
| --- | --- | --- |
| `list_books` | None | `{ books: Array<Book & { readerUrl }> }` |
| `create_book` | `title`, optional `description` | `{ book: Book, readerUrl }` |
| `list_branches` | `bookId` | `{ branches: Branch[] }` |
| `fork_branch` | `bookId`, `parentBranchId`, `eventId`, `name`, `hypothesis` | `{ branch: Branch, readerUrl }` |
| `read_context` | `bookId`, `branchId`, and context pagination parameters | `BranchContext & { readerUrl }` |
| `append_events` | `bookId`, `branchId`, `operationId`, `expectedRevision`, `expectedHeadId`, `events`, optional `causality` | `BatchResult & { readerUrl, eventUrls }` |

The `read_context` `readerUrl` points to `selectedEvent`. It points to the snapshot head when no event is selected. The `append_events` `readerUrl` points to the new head, and `eventUrls` is keyed by event ID.

## MCP errors

Application errors are returned as tool results with `isError: true`. Both text and structured content contain `{ code, error }`. Conflict results also contain `currentHeadId`, which is `null` for a conflict on an empty branch.

MCP error codes match HTTP application errors and include `invalid`, `not_found`, `outside_history`, `conflict`, and `unavailable`. Tool argument schema validation failures also return `invalid`.

## Related documentation

- [Architecture](ARCHITECTURE.en.md)
- [Glossary](GLOSSARY.en.md)
- [Usage guide](../../README.en.md)
