<div align="center">
  <img src="logo/transparent-bg/regyre-logo-256.png" alt="regyre" width="88" height="88">
  <h1>regyre</h1>
  <p><strong>One history, many possible futures.</strong></p>
  <p>Record events and their sources, change one assumption, and explore what follows on your own or with an AI agent.</p>
  <p>
    <a href="README.md">简体中文</a> ·
    <a href="https://github.com/xswt442-cmd/regyre/releases/latest">Download</a> ·
    <a href="#quick-start">Quick start</a> ·
    <a href="CHANGELOG.md">Changelog</a>
  </p>
  <p>
    <a href="https://github.com/xswt442-cmd/regyre/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/xswt442-cmd/regyre/actions/workflows/ci.yml/badge.svg?branch=main"></a>
    <a href="https://github.com/xswt442-cmd/regyre/releases"><img alt="Latest release" src="https://img.shields.io/github/v/release/xswt442-cmd/regyre?color=88602e"></a>
    <a href="LICENSE"><img alt="MIT" src="https://img.shields.io/badge/license-MIT-88602e"></a>
  </p>
</div>

## What if the railway went to North Bay?

In the fictional *Railways of Fog Harbor*, the railway ends at the old port. The docks expand, and a row of warehouses grows along the river.

Go back to the day the surveyors finished their work in 1908. Start a new branch and build the station at North Bay instead. A few years later, the ferry adds a night crossing to meet the last train. A market springs up by the landing.

![The railway graph shows one survey followed by two routes, one to the old port and one to North Bay.](docs/images/railway.png)

## Features

- **Chronicles** — Build a baseline of events with dates, source notes and links.
- **Branches and comparisons** — Fork at any event and record what changed. Both branches share the history up to that point. Read their continuations side by side.
- **Event graph** — Solid lines show sequence and dashed lines show causality. Select an event to inspect its sources and explanations or open it in the reader.
- **Agent handoffs** — External agents can use MCP to read the assumptions and history of a branch and resume it in a new session. You can also read and write without a model.

## Quick start

[Download a release](https://github.com/xswt442-cmd/regyre/releases/latest) for Linux amd64 (tar.gz) or Windows amd64 (ZIP). Both packages include the web interface. PostgreSQL is the only runtime dependency.

Start with a dedicated empty database. regyre creates the tables on first launch. The examples use the local database address from [Docker Compose](compose.yaml). Replace `DATABASE_URL` if you have your own database.

<details>
<summary>Linux · Run the downloaded package</summary>

```sh
tar -xzf regyre-v0.0.1-linux-amd64.tar.gz
cd regyre-v0.0.1-linux-amd64
export DATABASE_URL='postgres://regyre:regyre@127.0.0.1:55432/regyre?sslmode=disable'
./regyre
```

</details>

<details>
<summary>Windows · Run the downloaded package (PowerShell)</summary>

```powershell
Expand-Archive .\regyre-v0.0.1-windows-amd64.zip -DestinationPath .
Set-Location .\regyre-v0.0.1-windows-amd64
$env:DATABASE_URL = 'postgres://regyre:regyre@127.0.0.1:55432/regyre?sslmode=disable'
.\regyre.exe
```

</details>

<details>
<summary>Build from source · Go 1.26+, Node.js 24, Docker Compose</summary>

Start PostgreSQL 17 and build the web interface from the repository root.

```sh
docker compose up -d --wait
npm --prefix web ci
npm --prefix web run build
```

Set the environment variable in your terminal. The service reads its process environment. See [.env.example](.env.example) for the available settings.

```sh
export DATABASE_URL='postgres://regyre:regyre@127.0.0.1:55432/regyre?sslmode=disable'
go run ./cmd/regyre
```

In PowerShell, replace `export DATABASE_URL=` with `$env:DATABASE_URL=`. Press Ctrl+C to stop regyre. Run `docker compose stop` to stop PostgreSQL and keep the data.

</details>

Open the [local bookshelf](http://127.0.0.1:8080/), create a book and add a few events. Select one, choose **从此事件分叉** (Fork here), and enter your assumption. Add events to the new branch, then return to the fork point and choose **比较后续** (Compare continuations).

## Connect an MCP agent

Add `http://127.0.0.1:8080/mcp` to a client that supports Streamable HTTP. For example, in Claude Code run:

```sh
claude mcp add --transport http regyre http://127.0.0.1:8080/mcp
```

Choose **生成交接** (Generate handoff) in the reader, graph or comparison view. Send the copied instructions to your agent with a question.

> Continue the North Bay branch. Once the night ferry starts running, will merchants move from the old port to North Bay? Write two events, explain the causal link between them and send me the reading link.

A handoff continues from the branch head. To change an earlier event, fork there first. Local mode trusts users on the same machine. For remote use, configure the gateway and agent credentials as described in the [private hosting guide](docs/development/DEPLOYMENT.en.md).

## Documentation

[Glossary](docs/development/GLOSSARY.en.md) · [HTTP and MCP API](docs/development/API.en.md) · [Architecture](docs/development/ARCHITECTURE.en.md) · [Hosted deployment](docs/development/DEPLOYMENT.en.md) · [Contributing](.github/CONTRIBUTING.md) · [MIT license](LICENSE)
