[简体中文](README.md)

![regyre](logo/light-bg/regyre-logo-256.png)

# regyre

regyre is a single-user chronicle workspace that runs locally or behind a private gateway. It supports creating books and recording sourced baseline events.

## Start

regyre uses PostgreSQL 17 for durable state. Provide a reachable database through `DATABASE_URL`. When the database is empty, the service applies migrations before it starts listening.

### Release packages

Download the package for your platform from [Releases](https://github.com/xswt442-cmd/regyre/releases/latest):

- Linux amd64: `regyre-v0.0.1-linux-amd64.tar.gz`
- Windows amd64: `regyre-v0.0.1-windows-amd64.zip`

Start from the extracted package root, which contains `regyre` or `regyre.exe` and the `web/dist` directory required by the service. The release package already contains the built frontend, so Go and Node.js are not required.

Linux:

```sh
tar -xzf regyre-v0.0.1-linux-amd64.tar.gz
cd regyre-v0.0.1-linux-amd64
export DATABASE_URL='postgres://regyre:regyre@127.0.0.1:55432/regyre?sslmode=disable'
./regyre
```

Windows:

```powershell
Expand-Archive .\regyre-v0.0.1-windows-amd64.zip
Set-Location .\regyre-v0.0.1-windows-amd64
$env:DATABASE_URL = 'postgres://regyre:regyre@127.0.0.1:55432/regyre?sslmode=disable'
.\regyre.exe
```

### Run from source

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

To run migrations separately, use `go run ./cmd/regyre migrate`. The executable in the release package also supports `regyre migrate`.

After the service is ready, check [readiness](http://127.0.0.1:8080/readyz), then open the [local bookshelf](http://127.0.0.1:8080/). The default address is `127.0.0.1:8080`; set `REGYRE_ADDR` to change it. For frontend development, run `npm --prefix web run dev` in another terminal and open the [development page](http://127.0.0.1:5173/).

## Read and record

Create a book from the bookshelf, then add events at the end of its history. An event can include a date or version, a source note, and a link. Copy an event link to reopen its book, branch, and event directly. See the [regyre glossary](docs/development/GLOSSARY.en.md) for terminology.

Fork from any visible event by giving the branch a name and a hypothesis. The child inherits the history through the fork point, and the parent and child can advance independently. An append can include multiple events and explanations of their causal links.

Open the graph from the reader to explore all branches in the book. Solid lines connect predecessors, and dashed lines show causal links. Select an event to see its text, sources, and causal explanations, fork from it, or return to the reader.

The bookshelf remembers your reading position in this browser. The latest append link opens the last event successfully added on the server. Older books with just one writing branch use its head. When the order of older writes is uncertain, the bookshelf offers a baseline link.

Choose “比较后续” at a fork point in the reader or graph to compare the original branch with a child, or two children with each other. The shared history appears once. Continue on either side or copy its agent handoff instructions.

## Connect an external agent

From the reader or graph, choose “交给 Agent 续写” and copy the instructions to an agent. Continuations start at the branch head. Local mode requires no additional credentials. A hosted agent also needs gateway credentials. To explore a different history after an earlier event, fork there first. If the head has advanced, review the additions before proceeding.

In local mode, connect from the same machine to `http://127.0.0.1:8080/mcp` over Streamable HTTP. The following command adds regyre to Claude Code. Use the same address and transport in another MCP client.

```sh
claude mcp add --transport http regyre http://127.0.0.1:8080/mcp
```

> Use regyre to find “branch name” in “book title,” then read its hypothesis and history. Use the sources to write a continuation and distinguish the evidence from the speculation. Submit the events and causal links from the head you read. On conflict, read the context again before submitting.

Open the returned reader links in a browser. MCP and the bookshelf use the same database. Go binds to loopback. Local mode trusts users on the same machine, and private hosting uses a [trusted gateway](docs/development/DEPLOYMENT.en.md).

See the [HTTP and MCP API](docs/development/API.en.md) for inputs and errors, the [architecture](docs/development/ARCHITECTURE.en.md) for components and persistence, and the [engineering guide](AGENTS.md#verify) for verification commands.

## Stop

Press Ctrl+C in the regyre service and frontend development terminals. Run `docker compose stop` to stop PostgreSQL for the source workflow and preserve the data volume.
