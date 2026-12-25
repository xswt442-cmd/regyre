# regyre architecture

[简体中文](ARCHITECTURE.zh-CN.md)

regyre is a single-maintainer chronicle workspace. Browsers read, maintain, and inspect the graph. External agents read context and submit continuations through MCP. The Go application layer applies domain rules, and SQLite or PostgreSQL stores durable state.

## Runtime modes

Local mode is the default. One CGO-free Go binary embeds the React production build. When `DATABASE_URL` is unset, it creates a SQLite file in the user configuration directory and listens on `127.0.0.1:8080`. Local mode requires no Docker, PostgreSQL, or model provider.

The desktop client lives in the isolated `desktop/` submodule. It reuses `internal/localapp` to start the loopback HTTP/MCP service in-process, loads `http://127.0.0.1:<port>/` with MyGo and the system WebView, and provides a system tray and native settings window (`desktop.json`). Root `go.mod` and the headless `cmd/regyre` binary remain free of GUI dependencies.

Local mode can also use `deploy/selfhost/compose.yaml` to start the application and PostgreSQL. This template still runs with local write access, publishes the application only on the host loopback address, and keeps PostgreSQL visible only on the Compose network.

Hosted mode uses a Cloudflare Worker for static pages, the maintainer session gate, MCP machine identity verification, and origin proxying. The Go service runs on a private network, listens only on loopback, and connects to PostgreSQL. Anonymous visitors can read public books. After signing in, the maintainer can read and modify every book.

```mermaid
flowchart LR
    Browser["React reader"]
    Agent["External MCP client"]
    Worker["Cloudflare Worker"]
    App["Go application (HTTP and MCP)"]
    SQLite[("SQLite")]
    Postgres[("PostgreSQL")]

    Browser -->|Local mode| App
    Agent -->|Local mode| App
    Browser -->|Hosted pages| Worker
    Agent -->|Hosted MCP| Worker
    Worker -->|Authenticated API| App
    App -->|Local default| SQLite
    App -->|Hosted or explicit configuration| Postgres
```

## Component responsibilities

| Component | Responsibility |
| --- | --- |
| `cmd/regyre` | Parses startup arguments and environment variables, selects a storage backend, runs migrations, and wires HTTP and MCP. |
| `internal/localapp` | Shares local SQLite open/migrate, HTTP/MCP assembly, automatic port fallback and fixed-port conflict detection, and graceful shutdown between CLI and desktop. |
| `desktop` | Isolated Go submodule providing the MyGo WebView shell, single-instance lock, system tray, native settings window, and external-link/export adapters. |
| `internal/app` | Applies book, branch, event, visibility, revision, archive, pagination, concurrency, and idempotency rules. |
| `internal/store/sqlite` | Implements SQLite transactions and migrations with a pure Go driver. |
| `internal/store/postgres` | Implements the same storage interface and migrations with PostgreSQL. |
| `internal/httpapi` | Provides the JSON API, local static assets, hosted gateway checks, maintainer sessions, and readiness checks. |
| `internal/mcpapi` | Registers MCP tools, converts errors, and creates reader links. |
| `web` | Provides the bookshelf, reader, graph, comparison page, maintenance forms, and appearance settings. |
| `deploy/worker` | Serves static assets, verifies Access machine identity, and proxies API and MCP traffic in hosted mode. |
| `deploy/selfhost` | Provides the multi-stage image and Compose template for the local application and PostgreSQL. |

HTTP and MCP share one `app.Service`. The application layer enforces append, fork, revision, deletion, import, visibility, and conflict rules. Adapters only translate protocols.

## Data model

A book contains a title, description, stable ID, visibility, book-wide revision, and baseline branch ID. Visibility is `private` or `public`. New and imported books are private by default.

A branch stores its book, name, current head, baseline flag, parent branch, fork event, and hypothesis. An event stores its first-writing branch, predecessor, title, body, display time, sources, and kind. An explicit causal edge stores a source event, target event, and explanation. Append operation records store the branch-local operation ID, original payload, and first result.

Branch ancestry uses `parentBranchId` and `forkEventId`. Event order uses `predecessorId`. Explicit causality is independent of predecessor order, and the graph renders both edge types.

## Branches and reading

After a child branch forks at parent event B, B is the child's initial head. The child inherits the chronicle from the root through B. Events appended to the parent after B do not enter the child.

The reader follows predecessors from the head to the root and returns events in root-to-head order. A context read can pin a `snapshotHeadId` and paginate with `nextAfterEventId`. When `snapshotHeadId` matches the branch head, it skips the redundant visibility scan and fetches events, sources, and causality in batches. A head or event outside that snapshot cannot be used for an append.

`activeHypotheses` lists, in branch creation order, hypotheses whose fork points are visible in the current snapshot. A hypothesis whose fork point is outside the snapshot does not apply.

## Revisions and concurrency

The book-wide revision starts at 1. Editing a book, branch, or event and deleting a branch advance the revision. Appending and forking do not, while `changeVersion` advances on every mutation (including appends and forks) so whole-book deletion rejects stale requests.

Editing a shared event affects every visible history that contains it, computed by a forward `UNION ALL` traversal over event predecessors. The first edit returns the affected branches and requires confirmation of the exact set before writing. A changed set requires another confirmation.

An append transaction locks the book and branch, compares the expected revision and head, and writes events, sources, causal edges, the new head, and the operation result. The same operation ID with the same payload returns the first result. The same operation ID with a different payload returns a conflict.

SQLite enables WAL, foreign keys, a 5-second `busy_timeout`, and immediate write transactions. PostgreSQL uses row locks. Both backends apply the same application checks and return the same domain error classes.

## Access and visibility

Local mode trusts users on the same machine. Every API and MCP tool has full read and write access. The service still checks the loopback Host and request Origin.

In hosted mode, the Worker verifies Access machine credentials for `/mcp` and sets trusted gateway headers on origin requests. Go checks the origin Host, gateway secret, and client type again.

Anonymous browsers can list and read only `public` books. Private books, missing books, and private deep links return the same not-found response. The server rejects anonymous writes, exports, imports, and maintenance operations.

The maintainer signs in through `/api/session` with one email and password. Successful login sets a 30-day `__Host-regyre` cookie. The session token is bound to the maintainer email, password, and gateway secret, so changing any of them invalidates existing sessions.

MCP accepts only agents that pass machine identity verification. `update_book` has no `visibility` field. Publication and retraction require an HTTP revision from the maintainer interface. Every import creates a private book, and the maintainer must publish it separately.

## Frontend and appearance

The local Go service serves `/`, the reader, graph, and comparison pages with an embedded `index.html`. In hosted mode, the Worker serves the same static pages and checks whether a book deep link is visible to the current visitor.

The frontend determines the current mode and write permission from `/api/session`. Anonymous reading of a public book keeps the reader, graph, comparison, and appearance settings. The server rejects every write attempt.

Appearance has four independent axes: color scheme, font style, surface treatment, and motion feedback. Choices are stored in the current browser's `localStorage`. A synchronous first-paint script writes root classes and `theme-color` before React loads. `prefers-reduced-motion` overrides the motion setting.

## Archives and storage backends

JSON export uses `regyre.book.v1` and contains the book, topologically ordered branches and events, and explicit causal edges. Import validates the version, references, branch heads, predecessor topology, and causal topology before assigning new IDs in one transaction. Any failure rolls back the entire book.

Markdown export produces a readable archive organized by book metadata, baseline events, child branches, explicit causality, and sources.

SQLite supports the local single binary. PostgreSQL supports hosted mode and deployments that require an external database. Migrations run when the application starts. `regyre migrate` runs them without opening a listener. The repository validates parity with Go dual-store tests, frontend Vitest unit tests, and Playwright end-to-end tests.

## Current limits

This version serves one maintainer, one Go instance, and external agents. Hosted mode requires PostgreSQL. Anonymous access is book-level read-only access, with no teams, multiple users, or branch-level authorization.

The local container template uses `--container` to require local mode, `DATABASE_URL`, and a fixed port before changing the process listener to `0.0.0.0` inside the container. Compose still publishes the application only on `127.0.0.1:${REGYRE_PORT:-8080}` and publishes no database port. The template does not provide a Cloudflare Worker, maintainer sessions, or Access machine identity, so it does not replace hosted deployment.

## Related documentation

- [HTTP and MCP API](API.en.md)
- [Deployment](DEPLOYMENT.en.md)
- [Glossary](GLOSSARY.en.md)
- [Usage guide](../../README.en.md)
