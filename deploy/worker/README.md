# Regyre edge Worker

This package builds the authenticated edge Worker with the Cloudflare `cf` CLI.
It does not use Wrangler.

The Worker verifies machine Access JWTs for `/mcp`. Browser Access is not used.
Browser pages and assets are gated by the Go application's
`GET /api/session` response. The Worker authenticates every origin request
with its origin Access service token and trusted gateway headers.

## Bindings

Text bindings, supplied as build environment variables:

| Name | Required value |
| --- | --- |
| `ACCESS_TEAM_DOMAIN` | `https://<team-name>.cloudflareaccess.com` |
| `MACHINE_AUD` | MCP machine Access application AUD |
| `CANONICAL_ORIGIN` | `https://regyre.example.com` |
| `ORIGIN_BASE_URL` | `https://regyre-origin.example.com` |
| `VERSION` | Immutable release identifier |

Secret bindings, provisioned outside this repository:

| Name |
| --- |
| `ORIGIN_ACCESS_CLIENT_ID` |
| `ORIGIN_ACCESS_CLIENT_SECRET` |
| `GATEWAY_SECRET` |

The static asset binding is declared automatically as `ASSETS`.

## Request flow

| Request | Behavior |
| --- | --- |
| `GET /api/session` | Proxied to Go with owner gateway headers and only the `__Host-regyre` cookie. |
| `POST /api/session` | Proxied to Go as JSON login input. Only `Set-Cookie: __Host-regyre=...` is returned to the browser. |
| `/api/*` | Proxied to Go with owner gateway headers and only the `__Host-regyre` cookie. |
| `/readyz` | Requires a `204` response from `GET /api/session` before the owner health response is proxied. Anonymous requests receive `401`. |
| `/mcp` | Requires a valid machine Access JWT on every request, then proxies with agent gateway headers. Cookies and client authentication headers are removed. |
| Other `GET` and `HEAD` paths | Require a `204` from `GET /api/session`, then serve the static asset or SPA deep link. A `401` returns a standalone Chinese login page at the requested URL. |

The login form posts `{email,password}` to `/api/session`. A successful `204`
reloads the current deep link. The page contains no configuration or secrets.

## Build

From this directory, set the five text binding environment variables and run:

```powershell
npm ci
npm run typecheck
npm test
npm run build
```

`npm run build` builds `../../web` first and then the Worker. The uploadable
module is:

```text
.cloudflare/output/v1/workers/default/bundle/index.js
```

The generated Worker configuration is:

```text
.cloudflare/output/v1/workers/default/worker.config.json
```

Direct API upload metadata must replace the local test AUD with the provisioned
MCP Access application AUD and must not contain secret values.

## Observability

Workers Logs and traces use a `0.01` head sampling rate. Invocation logs are
disabled, query-string redaction is enabled, and application logs contain only
route, status, identity, version, and failure reason.
