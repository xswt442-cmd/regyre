[简体中文](README.md)

# regyre

regyre is a local workspace for chronicles. The bookshelf reads books from PostgreSQL.

## Start

Install Go 1.26 or later, Node.js 24, and Docker Compose. Start the dedicated database and build the web interface from the repository root.

```sh
docker compose up -d --wait
npm --prefix web ci
npm --prefix web run build
```

Set `DATABASE_URL` in your terminal using [.env.example](.env.example) as a reference. The Go service reads its process environment. This example uses PowerShell.

```powershell
$env:DATABASE_URL = 'postgres://regyre:regyre@127.0.0.1:55432/regyre?sslmode=disable'
go run ./cmd/regyre
```

The service migrates the database on startup. To run migrations separately, use `go run ./cmd/regyre migrate`.

Open the [local bookshelf](http://127.0.0.1:8080/). For frontend development, run `npm --prefix web run dev` in another terminal and open the [development page](http://127.0.0.1:5173/).

## Stop

Press Ctrl+C in the Go service and frontend development terminals. Run `docker compose stop` to stop PostgreSQL and preserve the data volume.
