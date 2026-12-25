# regyre engineering guide

Work on the requested scope and verify the current worktree before editing. The development branch is `dev`. Follow the [engineering standard](.github/engineering/ENGINEERING_STANDARD.md) and [contributing guide](.github/CONTRIBUTING.md). Keep local phase plans, handoffs, and acceptance evidence under the ignored `testplace/` directory.

## Product boundaries

- Keep branch ancestry and event causality distinct. Forking at an event shares history through that event. Each branch can then advance independently.
- Keep append, edit, cleanup, import/export, and fork rules in the Go application layer shared by HTTP and MCP. SQLite (default local mode) or PostgreSQL owns durable state via `internal/store`. The React/TypeScript reader and DAG use the same stable event and branch IDs.
- External agents supply continuations through MCP. Opening a book or reading its history must work without a model provider.

## Local skills

Use [domain-modeling](.agents/skills/domain-modeling/SKILL.md) when changing domain semantics and [frontend-design](.agents/skills/frontend-design/SKILL.md) when designing the reader or graph. Follow the repository standard for glossary placement and language pairs. Use [verification-before-completion](.agents/skills/verification-before-completion/SKILL.md) when checking a phase's acceptance criteria.

## Verify

Start the application and its dedicated PostgreSQL instance using the [README](README.en.md).

With GNU Make, use `make run`, `make migrate`, `make test`, `make race`, `make build` and `make docs`. `make web` installs `web/node_modules` only when `web/package-lock.json` is newer, then runs `lint`, `typecheck`, `test`, and `build`. Run `node scripts/scan-secrets.mjs` on tracked files and `node --test scripts/scan-secrets.test.mjs` for its unit tests. Use `go test -race -p 1 -count=1 ./...` on a native host with CGO and a C compiler. Run `npm --prefix web run lint` after installing the web dependencies.

- Run `git diff --check` for tracked changes and `gofmt -l cmd internal web logo` for Go formatting. The formatter should list no files.
- Run `go vet ./...`, `go test -p 1 -count=1 ./...` and `go build -o bin/regyre ./cmd/regyre` for the backend. Set `REGYRE_TEST_DATABASE_URL` to a dedicated test database to include PostgreSQL integration tests, which migrate it and write test records.
- In `desktop/`, run `gofmt -l .`, `go vet ./...` and `CGO_ENABLED=0 go test -count=1 ./...` for the isolated desktop submodule. Keep root `go.mod` and `cmd/regyre` free of GUI dependencies.
- Run `npm --prefix web ci`, `npm --prefix web run typecheck`, `npm --prefix web run test`, and `npm --prefix web run build` for the frontend before running Go vet/test/build (`web/embed.go` embeds `web/dist`).
- Check documentation with `node .agents/skills/mydocs/scripts/lint-docs.mjs README.md README.en.md docs --strict` and `node .agents/skills/myshuohua/scripts/lint-shuohua.mjs README.md README.en.md CHANGELOG.md docs --strict`.

For end-to-end verification, build the frontend and install Chromium with `npm --prefix web exec -- playwright install chromium`. With Compose running, create an empty test database and run the suite. This PowerShell example uses a separate database from the main application.

```powershell
docker compose exec -T postgres createdb -U regyre regyre_e2e
docker compose exec -T postgres createdb -U regyre regyre_hosted
$env:REGYRE_E2E_DATABASE_URL = 'postgres://regyre:regyre@127.0.0.1:55432/regyre_e2e?sslmode=disable'
$env:REGYRE_E2E_HOSTED_DATABASE_URL = 'postgres://regyre:regyre@127.0.0.1:55432/regyre_hosted?sslmode=disable'
npm --prefix web run test:e2e
```

Use a fresh database on each run. The suite builds and restarts Go on port 8083, calls Streamable HTTP MCP, and exercises the built application in Chromium. Set `REGYRE_BROWSER_CHANNEL=msedge` to use installed Microsoft Edge. Test artifacts are stored in `testplace/e2e-results/`.

Set `REGYRE_E2E_HOSTED_DATABASE_URL` to a separate empty database for the hosted gateway suite. Run `npm --prefix web run test:e2e -- hosted.spec.mjs` for that suite or `npm --prefix web run test:e2e -- local-*.spec.mjs` for the local flows. To run both in one command, set both database variables.

Run `npm --prefix deploy/worker ci`, `npm --prefix deploy/worker run typecheck` and `npm --prefix deploy/worker test`. After the web build, use the non-production bindings in [CI](.github/workflows/ci.yml) for `npm --prefix deploy/worker run build:worker`. Compare its static assets with `web/dist`.

Update both README files together. Keep API, ARCHITECTURE, DEPLOYMENT and GLOSSARY in `docs/development` paired by `.zh-CN.md` and `.en.md`. Run `node scripts/release.mjs "v$(node -p "require('./web/package.json').version")" --preview` to check the version, links and bilingual release sections, `node scripts/package.mjs` to cross-compile zero-CGO single binaries, and `node scripts/smoke.mjs <binary>` to verify embedded SQLite operation. Follow the [release runbook](docs/development/RELEASE.md) for package smoke tests and publication. A GitHub release does not deploy the hosted service.
