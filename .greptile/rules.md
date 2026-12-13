# regyre review context

regyre is a Go application backed by SQLite (default local mode) or PostgreSQL
with a React and TypeScript reader, plus a Cloudflare Worker deployment boundary.

- Treat branch ancestry and event causality as separate contracts. Forking at
  an event shares history through that event, after which each branch advances
  independently.
- Keep append and fork rules in the Go application layer shared by HTTP and
  MCP. SQLite or PostgreSQL owns durable state via `internal/store`, and the
  reader and DAG consume the same stable event and branch IDs.
- Review transaction boundaries, concurrent appends, idempotency, retries,
  conflict handling, snapshot pagination, and isolation between comparisons.
- Reading a book or its history must work without a model provider. External
  agents supply continuations through MCP.
- Review Worker authentication, origin and CORS checks, untrusted headers,
  proxy behavior, caching, and secret boundaries. Deployment configuration must
  not imply access to production credentials.
- Review reader deep links, DAG rendering, branch and event identity, handoff
  refresh, loading and retry states, and accessible error handling.
- Review GitHub Actions for least-privilege permissions, untrusted pull-request
  execution, fork safety, supply-chain exposure, and release provenance.
- Report reproducible correctness, security, concurrency, compatibility, and
  CI defects with concrete files and execution paths. Avoid style-only comments
  and speculative abstractions for unimplemented behavior.
- Treat review comments as advisory. CI and human judgment determine whether a
  pull request is ready.
