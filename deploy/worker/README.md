# Regyre edge Worker

This package builds the authenticated edge Worker with Cloudflare's `cf` CLI.
The [deployment guide](../../docs/development/DEPLOYMENT.en.md) defines the
hosted topology, bindings, request routing, credential boundaries, and login
behavior. This README covers the package build and generated artifacts.

## Build

Install the web and Worker dependencies from the repository root:

```powershell
npm --prefix web ci
npm --prefix deploy/worker ci
```

Set the five text bindings described in
[Worker configuration](../../docs/development/DEPLOYMENT.en.md#worker-configuration),
then run these commands from this directory:

```powershell
npm run typecheck
npm test
npm run build
```

`npm run build` builds `../../web` before the Worker. Provision the secret
bindings outside this repository as described in the deployment guide.

## Artifacts

The uploadable module is:

```text
.cloudflare/output/v1/workers/default/bundle/index.js
```

The generated Worker configuration is:

```text
.cloudflare/output/v1/workers/default/worker.config.json
```

Direct API upload metadata must use the provisioned MCP Access application AUD
and must not contain secret values.

## Observability

Workers Logs and traces use a `0.01` head sampling rate. Invocation logs are
disabled, query-string redaction is enabled, and application logs contain only
route, status, identity, version, and failure reason.
