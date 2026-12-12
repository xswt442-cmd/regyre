# Private hosting origin configuration

[简体中文](DEPLOYMENT.zh-CN.md)

Go defaults to `REGYRE_MODE=local` and handles browser and MCP requests on loopback. With private hosting, the trusted gateway serves the built frontend and forwards API and MCP traffic. Go and PostgreSQL stay on private networks.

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

## Gateway contract

| Public path | Identity checked by the gateway | Client type forwarded to Go |
| --- | --- | --- |
| Bookshelf, reader, graph, and static assets | Maintainer browser sign-in | Served by the gateway |
| `/api/*` | Maintainer browser sign-in | `owner` |
| `/mcp` | Individual agent machine credential | `agent` |
| `/readyz` | Internal health check | `owner` |

The Worker checks browser sessions with Go. Sign in at the original URL to receive a secure cookie and reopen the requested page. Configure Cloudflare Access service authentication for `/mcp` and the independent origin host. Rotate the maintainer password in the Go environment file and restart the service to invalidate previous sessions.

Delete incoming `X-Regyre-Gateway-Secret` and `X-Regyre-Client` headers, then set them from the configured origin secret and the route's client type. Go validates the browser session before handling business API requests. Preserve the actual Origin, MCP protocol headers, and response status for dynamic traffic. Disable caching for business responses.

For Cloudflare Access service tokens, configure the public `/mcp` address in a Streamable HTTP client with custom headers. Load `CF-Access-Client-Id` and `CF-Access-Client-Secret` from secure configuration and send both on initialization and subsequent requests. Browser, agent, and origin credentials are separate.
