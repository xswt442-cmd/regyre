# regyre engineering guide

Work on the requested scope and verify the current worktree before editing. The development branch is `dev`. Follow the [engineering standard](.github/engineering/ENGINEERING_STANDARD.md) and [contributing guide](.github/CONTRIBUTING.md). Keep local phase plans, handoffs, and acceptance evidence under the ignored `testplace/` directory.

## Product boundaries

- Keep branch ancestry and event causality distinct. Forking at an event shares history through that event. Each branch can then advance independently.
- Keep append and fork rules in the Go application layer shared by HTTP and MCP. PostgreSQL owns durable state. The React/TypeScript reader and DAG use the same stable event and branch IDs.
- External agents supply continuations through MCP. Opening a book or reading its history must work without a model provider.

## Local skills

Use [domain-modeling](.agents/skills/domain-modeling/SKILL.md) when changing domain semantics and [frontend-design](.agents/skills/frontend-design/SKILL.md) when designing the reader or graph. Follow the repository standard for glossary placement and language pairs. Use [verification-before-completion](.agents/skills/verification-before-completion/SKILL.md) when checking a phase's acceptance criteria.

## Verify

Start the application and its dedicated PostgreSQL instance using the [README](README.en.md).

- Run `git diff --check` for tracked changes and `gofmt -l cmd internal` for Go formatting. The formatter should list no files.
- Run `go test ./...` and `go build -o bin/regyre ./cmd/regyre` for the backend. Set `REGYRE_TEST_DATABASE_URL` to a dedicated test database to include PostgreSQL integration tests, which migrate it and write test records.
- Run `npm --prefix web ci`, `npm --prefix web run typecheck`, and `npm --prefix web run build` for the frontend.
- Check documentation with `node .agents/skills/mydocs/scripts/lint-docs.mjs README.md README.en.md docs --strict` and `node .agents/skills/myshuohua/scripts/lint-shuohua.mjs README.md README.en.md CHANGELOG.md docs --strict`.

Verify persistence against PostgreSQL, tool calls with an MCP client, and reading and graph interactions in a browser.
