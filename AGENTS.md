# regyre engineering guide

Work on the requested scope and verify the current worktree before editing. The development branch is `dev`. Follow the [engineering standard](.github/engineering/ENGINEERING_STANDARD.md) and [contributing guide](.github/CONTRIBUTING.md). Keep local phase plans, handoffs, and acceptance evidence under the ignored `testplace/` directory.

## Product boundaries

- Keep branch ancestry and event causality distinct. Forking at an event shares history through that event. Each branch can then advance independently.
- Keep append and fork rules in the Go application layer shared by HTTP and MCP. PostgreSQL owns durable state. The React/TypeScript reader and DAG use the same stable event and branch IDs.
- External agents supply continuations through MCP. Opening a book or reading its history must work without a model provider.

## Local skills

Use [domain-modeling](.agents/skills/domain-modeling/SKILL.md) when changing domain semantics and [frontend-design](.agents/skills/frontend-design/SKILL.md) when designing the reader or graph. Follow the repository standard for glossary placement and language pairs. Use [verification-before-completion](.agents/skills/verification-before-completion/SKILL.md) when checking a phase's acceptance criteria.

## Verify

Run `git diff --check` for tracked changes. Add the application build and test commands here as their entry points land. Verify persistence against PostgreSQL, tool calls with an MCP client, and reading and graph interactions in a browser.
