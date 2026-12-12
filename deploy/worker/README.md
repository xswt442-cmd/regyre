# Regyre edge Worker

This package builds the authenticated edge Worker with the Cloudflare `cf` CLI.
It does not use Wrangler.

## Bindings

Text bindings, supplied as build environment variables:

| Name | Required value |
| --- | --- |
| `ACCESS_TEAM_DOMAIN` | `https://<team-name>.cloudflareaccess.com` |
| `BROWSER_AUD` | Browser Access application AUD |
| `MACHINE_AUD` | Machine Access application AUD |
| `CANONICAL_ORIGIN` | `https://regyre.xswt.fyi` |
| `ORIGIN_BASE_URL` | `https://regyre-origin.xswt.fyi` |
| `VERSION` | Immutable release identifier |

Secret bindings, provisioned outside this repository:

| Name |
| --- |
| `OWNER_EMAIL` |
| `ORIGIN_ACCESS_CLIENT_ID` |
| `ORIGIN_ACCESS_CLIENT_SECRET` |
| `GATEWAY_SECRET` |

The static asset binding is declared automatically as `ASSETS`.

## Build

From this directory, set the six text binding environment variables and run:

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

Direct API upload metadata must replace any local AUD values with the two
provisioned Access application AUDs and must not contain secret values.

## Observability

Workers Logs and traces use a `0.01` head sampling rate. Invocation logs are
disabled, query-string redaction is enabled, and application logs contain only
route, status, identity, version, and failure reason.
