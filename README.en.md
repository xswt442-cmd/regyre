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

## What if Nintendo had kept the Sony deal in 1991?

On June 1, 1991, at CES in Chicago, Sony unveiled a prototype Play Station console built with Nintendo. The very next day, Nintendo publicly ended the partnership and signed with Philips instead. Blindsided on stage, Sony chose to build its own standalone console and shipped the original PlayStation three years later.

Branch directly from that June 1 showcase and suppose both companies stayed at the table to revise licensing terms. The SNES CD add-on launches on schedule, Sony remains a sound-chip and hardware supplier, and the console race follows a different path.

![The graph for the 1991 CES Nintendo and Sony chronicle splits at the joint console reveal between Sony launching PlayStation alone and shipping the shared SNES CD add-on.](docs/images/ces-1991.png)

## Features

- **Chronicles and revisions** — Build a baseline of events with dates, source notes and links. Edit books, branches and events safely, or delete childless branches.
- **Branches and comparisons** — Fork at any event and record what changed. Both branches share the history up to that point. Read their continuations side by side.
- **Event graph and appearance** — Solid lines show sequence and dashed lines show causality. Select an event to focus connected history and explanations, with 4 color schemes, 3 font styles, 3 surface styles and 3 motion levels.
- **Agent handoffs and portability** — External agents use MCP to read assumptions and inherited history, while daily reading and writing need no model. Export/import lossless JSON or Markdown archives, and publish selected books read-only in hosted mode.

## Quick start

[Download a release](https://github.com/xswt442-cmd/regyre/releases/latest) for Linux amd64 or Windows amd64. Releases include both zero-dependency headless executables and desktop clients with the web interface and SQLite built in.

<details>
<summary>Desktop client · Windows and Linux (system tray + native settings)</summary>

On Windows, launch `regyre-desktop-v0.0.4-windows-amd64.exe` directly with no console window. On Linux, grant execute permission to `regyre-desktop-v0.0.4-linux-amd64.AppImage` and run it (requires system GTK 4.14+ and WebKitGTK 6.0):

```sh
chmod +x ./regyre-desktop-v0.0.4-linux-amd64.AppImage
./regyre-desktop-v0.0.4-linux-amd64.AppImage
```

Closing the main window minimizes to the system tray by default and keeps `/mcp` online. Use the tray menu to copy the MCP URL, open the reader in a browser, or open the native settings window to configure port policy, SQLite path, and close behavior.

</details>

<details>
<summary>Linux · Run the single executable (zero-config SQLite)</summary>

```sh
chmod +x ./regyre-v0.0.4-linux-amd64
./regyre-v0.0.4-linux-amd64 --open
```

</details>

<details>
<summary>Windows · Run the single executable (PowerShell)</summary>

```powershell
.\regyre-v0.0.4-windows-amd64.exe --open
```

</details>

<details>
<summary>Docker self-hosting · App + PostgreSQL 17</summary>

Start the self-hosted stack from the repository root (published only on host `127.0.0.1:8080`, with PostgreSQL kept inside the Compose network):

```sh
docker compose -f deploy/selfhost/compose.yaml up --build -d
```

</details>

<details>
<summary>Build from source · Go 1.27+, Node.js 24</summary>

Build the web bundle (embedded into Go) and launch locally (uses embedded SQLite by default):

```sh
npm --prefix web ci
npm --prefix web run build
go run ./cmd/regyre --open
```

To connect to local development PostgreSQL 17 instead, start [Docker Compose](compose.yaml) and set `DATABASE_URL`:

```sh
docker compose up -d --wait
export DATABASE_URL='postgres://regyre:regyre@127.0.0.1:55432/regyre?sslmode=disable'
go run ./cmd/regyre
```

In PowerShell, replace `export DATABASE_URL=` with `$env:DATABASE_URL=`. Press Ctrl+C to stop regyre. Run `docker compose stop` to stop PostgreSQL and keep the data. See [deployment docs](docs/development/DEPLOYMENT.en.md) for all flags and options.

</details>

Open the [local bookshelf](http://127.0.0.1:8080/), create a book and add a few events. Select one, choose **从此事件分叉** (Fork here), and enter your assumption. Add events to the new branch, then return to the fork point and choose **比较后续** (Compare continuations).

## Connect an MCP agent

Add `http://127.0.0.1:8080/mcp` to a client that supports Streamable HTTP. For example, in Claude Code run:

```sh
claude mcp add --transport http regyre http://127.0.0.1:8080/mcp
```

Choose **生成交接** (Generate handoff) in the reader or comparison view (or **交给 Agent 续写** in the graph toolbar). Send the copied instructions to your agent with a question.

> Continue the joint-release branch (`按原协议联手发售`). Once the SNES CD add-on ships in 1992, do third-party studios commit to large-capacity CD games, and how does Sega respond? Write two events, explain the causal link between them and send me the reading link.

A handoff continues from the branch head. To change an earlier event, fork there first. Local mode trusts users on the same machine. For remote use, configure the gateway and agent credentials as described in the [private hosting guide](docs/development/DEPLOYMENT.en.md).

## Documentation

[Glossary](docs/development/GLOSSARY.en.md) · [HTTP and MCP API](docs/development/API.en.md) · [Architecture](docs/development/ARCHITECTURE.en.md) · [Hosted deployment](docs/development/DEPLOYMENT.en.md) · [Contributing](.github/CONTRIBUTING.md) · [MIT license](LICENSE)
