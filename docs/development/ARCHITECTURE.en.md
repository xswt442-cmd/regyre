# regyre architecture

[简体中文](ARCHITECTURE.zh-CN.md)

regyre is a single-user chronicle workspace that can run locally or in private hosting. The browser reads and writes chronicle text, external agents continue work through MCP, the Go service applies domain rules, and PostgreSQL stores durable state. See the [README](../../README.en.md) for startup and usage.

## Scope

The current implementation provides a bookshelf, baseline events, named branches, explicit causal links, chronicle reading, a book graph, and Streamable HTTP MCP. One Go application service handles reads, writes, and forks.

The application can start, open a book, and read history without a model provider. External agents generate continuations, while the application validates and stores their events and relationships.

## Components

```mermaid
flowchart LR
    Browser["React reader and graph"]
    Agent["External MCP client"]
    Worker["Hosted Worker (auth and assets)"]
    App["Go service (HTTP and MCP)"]

    Browser -->|Local mode| App
    Agent -->|Local mode| App
    Browser -->|Hosted pages and API| Worker
    Agent -->|Hosted MCP| Worker
    Worker -->|Authenticated requests| App
    App --> DB[("PostgreSQL")]
```

| Component | Responsibility |
| --- | --- |
| `cmd/regyre` | Reads environment configuration, runs migrations, listens on a loopback address, and wires the HTTP and MCP handlers. |
| `internal/app` | Implements book, branch, event, causality, pagination, transaction, idempotency, and visibility rules. |
| `internal/httpapi` | Provides the JSON HTTP API, static frontend, Host and Origin checks, and readiness checks. |
| `internal/mcpapi` | Registers MCP tools, converts application errors, and creates absolute reader links. |
| `internal/postgres` | Stores migrations and applies them through Goose when the service starts. |
| `web` | Provides the bookshelf, reader, and graph with React and TypeScript. |
| `deploy/worker` | Serves assets, gates the maintainer session, verifies MCP machine identity, and proxies origin requests in hosted mode. |

## Request paths

In local mode, Go serves the frontend plus `/api/` and `/mcp` directly. In hosted mode, the Worker serves frontend assets, checks the browser session or MCP machine identity, and forwards `/api/` and `/mcp` to Go on the private network. HTTP and MCP call the same `app.Service`.

The HTTP API and MCP do not duplicate domain rules. The application layer enforces fork visibility, expected heads, batch atomicity, causal sources, and idempotent replay.

## Data model

| Object | Durable fields and relationships |
| --- | --- |
| Book | `id`, title, description, update time, and `baselineBranchId`. |
| Branch | `id`, owning book, name, current head, baseline flag, parent branch, fork event, and hypothesis. |
| Event | `id`, branch that first wrote it, predecessor, title, body, display time, sources, and kind. |
| Causal link | Source event, target event, and explanation. |
| Append operation | Branch-local operation ID, original request, final event, and batch response. |

Branch ancestry uses `parentBranchId` and `forkEventId`. Event order follows `predecessorId`. Causal links are stored in the `causal_edges` table.

An event's `branchId` identifies the branch that first wrote it. When another branch reads the event, the shared ancestor keeps its original writing branch and event kind.

## Branches and causality

After a child branch forks at event B, its head starts at B. The child inherits the chronicle from the root through B, and events appended to the parent after B do not enter the child.

A causal source can be an event visible from the expected head or an earlier event in the same batch. A target must be a new event in that batch. The application rejects cross-book sources, sibling-only sources, self-links, reverse dependencies, and duplicate causal links.

Predecessor edges define reading order. Causal edges describe explained influence. The book graph returns both edge types and de-duplicates events by stable event ID.

## Transactions and idempotency

An append locks the branch row, compares the expected head, writes all events and sources, writes causal edges, advances the head, and records the operation result in one transaction. Any failure rolls back the entire batch.

`operationId` identifies one append within a branch. Retrying the same operation ID with the same request payload returns the first stored result. Reusing the operation ID with a different payload returns a conflict.

When two clients submit different operations from the same head, the transaction lock lets one operation succeed and returns the current head to the other. The caller can read the latest context before appending or forking.

## Reads and pagination

Chronicle reads run in a repeatable-read transaction. The application follows predecessors from the current head to the root, returns events in root-to-head order, and reads related causal links from the same snapshot.

Context reads default to the current branch head. When a request supplies `snapshotHeadId`, that event must belong to the branch's visible history. Pages advance from root to head, and `afterEventId` must belong to the same snapshot.

Each context page contains 50 events by default and at most 200. When another page exists, `nextAfterEventId` provides its cursor. The returned branch head and final lineage entry are pinned to the snapshot so an agent does not append to a newer head it has not read.

## IDs and reader links

Books, branches, and events use PostgreSQL UUIDs. IDs returned by the API remain stable, and the reader, graph, and MCP use the same IDs.

Reader links use `/books/{book}?branch={branch}&event={event}`. Graph links use `/books/{book}/graph?branch={branch}&event={event}`. `branch` and `event` are query parameters, so a shared ancestor can be addressed directly.

MCP returns absolute links using the listening address in local mode and the configured public HTTPS origin in hosted mode. Book and fork results include `readerUrl`, and batch append results also include `eventUrls` indexed by event ID.

## Access boundary

The service binds to loopback. Local mode accepts `localhost` or a loopback IP in the Host header. Hosted mode checks gateway authentication, internal client type, origin Host, and browser Origin. See [private hosting](DEPLOYMENT.en.md) for configuration and forwarding rules.

Local mode trusts users on the same machine. In hosted mode, Go authenticates the maintainer and validates browser sessions. The trusted gateway checks agent identity.

Archive imports and MCP requests accept up to 64 MiB. Other JSON API requests accept up to 1 MiB. HTTP API requests and MCP tool calls use a 5-second application timeout. Source URLs accept only http or https.

## MCP sessions

MCP uses Streamable HTTP with JSON responses. Server sessions are temporary and time out after 15 minutes. After a disconnect, a new session discovers the tools again.

Books, branches, events, and append results remain in PostgreSQL. Losing a temporary session does not affect durable IDs, reader links, or later reads.

## Current limits

The current version serves one maintainer and their agents using a single Go instance. Database migrations run automatically when the service starts.

## Related documentation

- [HTTP and MCP API](API.en.md)
- [Glossary](GLOSSARY.en.md)
- [Usage guide](../../README.en.md)
