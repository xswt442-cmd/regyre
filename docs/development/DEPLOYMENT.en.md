# regyre deployment

[简体中文](DEPLOYMENT.zh-CN.md)

regyre provides three runtime forms: a local single binary, a desktop client, and private hosting. All share the same Go domain service and differ in storage backend, desktop shell, static asset source, and access boundary.

## Local single binary

Local mode is the default configuration. Run `regyre` or `regyre.exe` to start with SQLite on `127.0.0.1:8080`.

```sh
./regyre
```

The first start creates the database directory, runs migrations, and checks SQLite integrity. The default database is `regyre/regyre.db` under the user configuration directory. The following options change its location and startup behavior.

```sh
./regyre --db ./data/regyre.db --addr 127.0.0.1:8080 --open
```

| Setting | Effect |
| --- | --- |
| `--db <path>` | Sets the SQLite file and takes precedence over the environment variable. |
| `REGYRE_SQLITE_PATH` | Sets the default SQLite file location. |
| `--addr <loopback:port>` | Overrides `REGYRE_ADDR`. Accepts only a loopback IP and numeric port. |
| `REGYRE_ADDR` | Defaults to `127.0.0.1:8080`. |
| `--open` or `REGYRE_OPEN=true` | Opens the default browser after local startup. |
| `REGYRE_WEB_DIR` | Uses an external Web build instead of embedded assets for frontend development. |

The local binary embeds the Web build. Build with `npm --prefix web run build`, then build Go with `CGO_ENABLED=0`. Startup logs report the listening address, MCP address, and database location.

`regyre migrate` runs migrations and exits. Normal startup runs the same migrations before listening. In hosted mode, `regyre migrate` requires only `REGYRE_MODE=hosted` and `DATABASE_URL`, with no HTTP listener or maintainer auth variables.

## Desktop client

The desktop client is built from the isolated `desktop/` submodule with `CGO_ENABLED=0`. It shares the default SQLite path and local loopback HTTP/MCP runtime:

- Windows: launch `regyre-desktop-v0.0.4-windows-amd64.exe` directly with no console window.
- Linux: run `chmod +x` on `regyre-desktop-v0.0.4-linux-amd64.AppImage` (requires system GTK 4.14+ and WebKitGTK 6.0: `libwebkitgtk-6.0-4` on Ubuntu/Debian, `webkitgtk6.0` on Fedora, `webkitgtk-6.0` on Arch).

Pass `--version` to print the version and exit. Settings are stored in `regyre/desktop.json` under the user configuration directory (alongside the default `regyre.db`):

| Field | Default | Effect |
| --- | --- | --- |
| `port` | `8080` | Target loopback port (`1`–`65535`). |
| `portMode` | `"auto"` | `"auto"` falls back to a free port when busy; `"fixed"` prompts on conflict. |
| `sqlitePath` | `""` | Empty uses the default SQLite path; otherwise points to a custom `.db` file. |
| `closeBehavior` | `"minimize_to_tray"` | `"minimize_to_tray"` hides the window and keeps `/mcp` online; `"quit"` exits immediately. |

## Local container

`deploy/selfhost/compose.yaml` starts the application and PostgreSQL 17. The image produces a CGO-free binary with embedded frontend assets in Node and Go build stages, copies system CA root certificates (`/etc/ssl/certs/ca-certificates.crt`) for TLS PostgreSQL connections, and runs as a non-root user. Compose enables a read-only root filesystem (`read_only: true`), `cap_drop: [ALL]`, `no-new-privileges:true`, and the built-in `regyre healthcheck` probe. The application reaches PostgreSQL over the Compose network, and the database publishes no host port.

```sh
docker compose -f deploy/selfhost/compose.yaml up --build -d
curl http://127.0.0.1:8080/readyz
```

Open `http://127.0.0.1:8080/` after startup. The application is published only on the host loopback address, so other machines on the LAN cannot connect directly. Set `REGYRE_PORT` to change the port. The container listener and host publication use the same port.

The image entry point runs `regyre --container`. This option requires local mode, `DATABASE_URL`, and a fixed port, then sets the container listener to `0.0.0.0` so the Compose port mapping can reach the application. Compose keeps the host binding fixed to `127.0.0.1`. This template is a local deployment and does not include the hosted Worker, maintainer sessions, or Access machine identity.

PostgreSQL data is stored in a Compose volume. Stopping and recreating the application container does not delete that volume. Inspect status and logs with `docker compose -f deploy/selfhost/compose.yaml ps` and `docker compose -f deploy/selfhost/compose.yaml logs app`.

## Local PostgreSQL

Local mode can also use PostgreSQL through `DATABASE_URL`. The root `compose.yaml` starts development PostgreSQL 17 only and publishes the database on `127.0.0.1:55432`.

```sh
docker compose up -d --wait
export DATABASE_URL='postgres://regyre:regyre@127.0.0.1:55432/regyre?sslmode=disable'
./regyre
```

This Compose file does not start the regyre application and is not a hosting deployment.

## Hosted topology

Hosted mode has a public Worker, a private Go service, and private PostgreSQL. The Worker serves frontend assets and verifies browser and agent identity. The Go service accepts only Worker origin requests and must not be exposed directly to the public internet.

```mermaid
flowchart LR
    Browser["Browser"]
    Agent["MCP agent"]
    Worker["Cloudflare Worker"]
    Go["Go service"]
    DB[("PostgreSQL")]

    Browser --> Worker
    Agent --> Worker
    Worker -->|Trusted origin headers| Go
    Go --> DB
```

Hosted mode requires `DATABASE_URL`. `REGYRE_MODE=hosted` refuses to start without PostgreSQL.

## Go configuration

| Environment variable | Hosted value |
| --- | --- |
| `REGYRE_MODE` | `hosted` |
| `DATABASE_URL` | Private PostgreSQL connection address |
| `REGYRE_ADDR` | Loopback IP and port such as `127.0.0.1:8080` |
| `REGYRE_PUBLIC_ORIGIN` | Public HTTPS origin used by browsers, without path, query, fragment, or credentials |
| `REGYRE_ORIGIN_HOST` | Separate DNS hostname used for Worker origin requests, without port or path |
| `REGYRE_GATEWAY_SECRET` | 32 random bytes encoded as 64 lowercase hexadecimal characters |
| `REGYRE_OWNER_EMAIL` | Sole maintainer email |
| `REGYRE_OWNER_PASSWORD` | Random password of at least 20 characters |

`REGYRE_PUBLIC_ORIGIN` and `REGYRE_ORIGIN_HOST` must use different hostnames. Generate the gateway secret with a secure random source such as `openssl rand -hex 32`, and configure it in both the Worker and Go.

Go does not read `.env` files. The service manager must inject environment variables before starting the process. [regyre.env.example](../../deploy/selfhost/regyre.env.example) provides the hosted origin template.

## Worker configuration

See the [Worker README](../../deploy/worker/README.md) for build commands and artifacts.

| Binding | Value |
| --- | --- |
| `ACCESS_TEAM_DOMAIN` | Cloudflare Access team HTTPS domain |
| `MACHINE_AUD` | 64-character lowercase hexadecimal AUD for the Access application guarding `/mcp` |
| `CANONICAL_ORIGIN` | Public browser HTTPS origin, equal to `REGYRE_PUBLIC_ORIGIN` |
| `ORIGIN_BASE_URL` | HTTPS origin whose hostname equals `REGYRE_ORIGIN_HOST` |
| `VERSION` | Immutable Worker build identifier |
| `ORIGIN_ACCESS_CLIENT_ID` | Client ID of the Access service token for the independent origin |
| `ORIGIN_ACCESS_CLIENT_SECRET` | Secret for that service token |
| `GATEWAY_SECRET` | 64-character lowercase hexadecimal value equal to `REGYRE_GATEWAY_SECRET` |

Public `/mcp` uses a separate Access service token for each agent. The Worker uses another service token to reach the Go origin. Browser, agent, and origin credentials are managed separately.

## Gateway contract

| Public path | Worker behavior | Client type forwarded to Go |
| --- | --- | --- |
| `/`, `/books/{book}`, graph, comparison, and static assets | Serves static pages. Checks visibility before a book deep link. | Pages do not use the business proxy |
| `/api/session` | Allows login requests and existing-session checks | `owner` |
| Other `/api/*` reads | Proxies. Go distinguishes a maintainer session from anonymous public reads. | `owner` |
| `/api/*` writes, deletions, and exports | Writes and exports require a maintainer session | `owner` |
| `/mcp` | Verifies Access machine identity | `agent` |
| `/readyz` | Requires a maintainer session | `owner` |

The Worker removes client-provided `X-Regyre-Gateway-Secret` and `X-Regyre-Client`, then writes both from its restricted configuration. Go checks the loopback origin Host, gateway secret, and client type. Browser writes must also carry the public Origin.

The Worker forwards only the `__Host-regyre` session cookie to Go and preserves MCP protocol headers and fields needed for streaming requests. Dynamic responses and HTML pages set `Cache-Control: no-store`, while content-hashed `/assets/*` files return `public, max-age=31536000, immutable`. The Worker sends `Strict-Transport-Security: max-age=31536000; includeSubDomains`, so the apex domain and all subdomains must serve valid HTTPS before enabling it.

## Sessions and visibility

Anonymous browsers reach the home page and public books without a login wall. When no public book exists, the home page shows the empty bookshelf state “暂无公开史书” (No public books). Private book deep links return `404`.

The maintainer selects “维护者登录” (Maintainer sign-in) and submits an email and password to `/api/session`. Success sets a 30-day secure cookie. After sign-in, every book is visible and writes, revisions, deletions, imports, exports, and handoffs are available.

Changing `REGYRE_OWNER_EMAIL`, `REGYRE_OWNER_PASSWORD`, or `REGYRE_GATEWAY_SECRET` and restarting Go, or calling `DELETE /api/session` with a valid session to rotate `epoch`, invalidates every existing session. To rotate one agent, replace only its Access machine credential. To rotate the origin secret, update the Worker and Go together.

Configure Cloudflare WAF edge rate limiting for `POST /api/session` alongside the origin's per-IP rate limit (aggregating IPv6 by `/64` prefix) and global sliding-window backoff.

Every imported book is stored as `private`. After a successful import, the maintainer must open “维护史书” (Maintain book) and confirm publication separately. An MCP tool cannot replace this step.

## Operations

Both local and hosted services expose `GET /readyz`. A reachable database returns `{"ready":true}`, and a failed check returns `503` with `{"ready":false}`. In hosted mode, Worker `/readyz` requires an authenticated maintainer session, whereas the Go origin `/readyz` verifies trusted gateway headers (`Host`, `X-Regyre-Gateway-Secret`, and `X-Regyre-Client`). Container health checks run `regyre healthcheck` directly.

SQLite runs foreign-key and integrity checks after each migration. To back up SQLite, stop the application and preserve the database file and any WAL files in the same directory. PostgreSQL uses its normal backup and restore process.

Database migrations run automatically at service startup. Back up the database and verify migration and restore against a separate empty database before deploying a new version.

## Related documentation

- [Architecture](ARCHITECTURE.en.md)
- [HTTP and MCP API](API.en.md)
- [Glossary](GLOSSARY.en.md)
- [Usage guide](../../README.en.md)
