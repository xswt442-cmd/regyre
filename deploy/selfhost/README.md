# Self-hosted Go service

This directory contains the environment template for running the regyre Go
service in hosted mode. It covers the private Go origin. PostgreSQL, TLS, the
authenticated gateway, and the edge Worker are separate deployment components.

## Prepare

1. Create a dedicated PostgreSQL 17 database and a login limited to that
   database with the privileges needed for schema migrations.
2. Copy `regyre.env.example` to a location outside the repository.
3. Fill both empty values, replace every `<...>` placeholder and restrict the file to the service
   account.
4. Set the matching Worker bindings described in
   [Private hosting deployment](../../docs/development/DEPLOYMENT.en.md).

`REGYRE_PUBLIC_ORIGIN` is the browser-facing HTTPS origin.
`REGYRE_ORIGIN_HOST` is the separate DNS hostname on authenticated requests
forwarded to Go. `REGYRE_ADDR` must use a loopback IP because the public edge
terminates TLS and handles authentication.

The owner password must contain at least 20 characters. The gateway secret must
be exactly 64 lowercase hexadecimal characters, for example from
`openssl rand -hex 32`. Keep the same gateway secret in the Worker's
`GATEWAY_SECRET` binding and the Go service's `REGYRE_GATEWAY_SECRET`.

## Run

Load the completed file into the process environment and start the service:

```sh
ENV_FILE='<path-to-restricted-env-file>'
set -a
. "$ENV_FILE"
set +a
./regyre
```

The service applies pending database migrations before it starts listening.
`./regyre migrate` performs the same migrations without starting the server.
The Go process does not parse the environment file, so a service manager must
inject the values when it starts the process.

## Local container stack

[`Dockerfile`](Dockerfile) and [`compose.yaml`](compose.yaml) run the local
PostgreSQL 17 stack in containers:

```sh
docker compose -f deploy/selfhost/compose.yaml up --build
```

- `REGYRE_PORT` (default `8080`) controls the host port published on
  `127.0.0.1:${REGYRE_PORT:-8080}`.
- Inside the app container, `Dockerfile` passes `--container` so Go listens on
  `0.0.0.0:${REGYRE_PORT:-8080}` on the private Compose network while keeping
  the published host port restricted to loopback (`127.0.0.1`). `--container` is
  valid only in local mode with `DATABASE_URL` and must not be exposed directly
  on public interfaces.

For the Worker, set `CANONICAL_ORIGIN` to the value of
`REGYRE_PUBLIC_ORIGIN` and `ORIGIN_BASE_URL` to
`https://<REGYRE_ORIGIN_HOST>`. Its `GATEWAY_SECRET` must match
`REGYRE_GATEWAY_SECRET`. The Worker package is documented in
[`deploy/worker`](../worker/README.md).

Do not expose the Go listener directly to the public network. The gateway must
strip incoming trusted headers and set them from its own restricted
configuration before forwarding requests.
