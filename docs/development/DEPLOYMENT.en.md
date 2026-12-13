# Private hosting deployment and origin configuration

[简体中文](DEPLOYMENT.zh-CN.md)

Go defaults to `REGYRE_MODE=local` and handles browser and MCP requests on loopback. With private hosting, a Cloudflare Worker serves the built frontend, enforces identity gates, and forwards API and MCP traffic. Go and PostgreSQL stay on private networks.

## Go configuration

| Environment variable | Value in hosted mode |
| --- | --- |
| `REGYRE_MODE` | `hosted` |
| `REGYRE_OWNER_EMAIL` | Login email for the sole maintainer |
| `REGYRE_OWNER_PASSWORD` | Random password of at least 20 characters stored in restricted server configuration |
| `REGYRE_ADDR` | A loopback address and port such as `127.0.0.1:8080` |
| `REGYRE_PUBLIC_ORIGIN` | Browser HTTPS origin, used for MCP deep links |
| `REGYRE_ORIGIN_HOST` | Forwarded Host, a separate DNS hostname from the public address |
| `REGYRE_GATEWAY_SECRET` | 32 random bytes encoded as 64 lowercase hexadecimal characters |
| `DATABASE_URL` | Private PostgreSQL connection address |

Store the origin secret in the gateway's secret configuration and the Go service's restricted environment. For an individual agent rotation, replace only its gateway credential. Coordinate gateway and Go updates when rotating the origin secret. Verify connectivity once both use the new value.

## Worker configuration

See the [Worker documentation](../../deploy/worker/README.md) for package build
commands and artifact paths. Hosted deployment requires the following
environment bindings.

| Binding | Value in hosted mode |
| --- | --- |
| `ACCESS_TEAM_DOMAIN` | Cloudflare Access team domain, such as `https://<team-name>.cloudflareaccess.com` |
| `MACHINE_AUD` | 64-character lowercase hexadecimal AUD for the Access application guarding `/mcp` |
| `CANONICAL_ORIGIN` | Public HTTPS origin used by browsers, equal to `REGYRE_PUBLIC_ORIGIN` |
| `ORIGIN_BASE_URL` | HTTPS origin URL whose hostname equals `REGYRE_ORIGIN_HOST` |
| `VERSION` | Immutable Worker build identifier |
| `ORIGIN_ACCESS_CLIENT_ID` | Client ID of the Access service token for the independent origin |
| `ORIGIN_ACCESS_CLIENT_SECRET` | Secret for that service token |
| `GATEWAY_SECRET` | 64-character lowercase hexadecimal value equal to `REGYRE_GATEWAY_SECRET` |

`CANONICAL_ORIGIN` and `ORIGIN_BASE_URL` must use different hostnames. The agent service token for public `/mcp` and the Worker's service token for the origin are separate credentials.

## Gateway contract

| Public path | Identity checked by the gateway | Client type forwarded to Go |
| --- | --- | --- |
| Bookshelf, reader, graph, and static assets | Maintainer browser sign-in | Served by the gateway |
| `/api/session` | Go verifies login input; a secure cookie verifies an existing session | `owner` |
| `/api/*`, excluding the session endpoint | Maintainer browser sign-in | `owner` |
| `/mcp` | Individual agent machine credential | `agent` |
| `/readyz` | Maintainer browser sign-in | `owner` |

Browser pages do not use a Cloudflare Access identity. Before serving pages or `/readyz`, the Worker checks the session with Go. Sign in at the original URL to receive a secure cookie and reopen the requested page. Use an Access machine identity policy for `/mcp` and an Access service token for the independent origin. Rotate the maintainer password in the Go environment file and restart the service to invalidate previous sessions.

Delete incoming `X-Regyre-Gateway-Secret` and `X-Regyre-Client` headers, then set them from the configured origin secret and the route's client type. Go validates the browser session before handling business API requests. Preserve the actual Origin, MCP protocol headers, and response status for dynamic traffic. Disable caching for business responses.

For an agent connecting to public `/mcp`, configure that address in a Streamable HTTP client with custom headers. Load the agent service token's `CF-Access-Client-Id` and `CF-Access-Client-Secret` from secure configuration and send both on initialization and subsequent requests. Browser, agent, and origin credentials are separate.
