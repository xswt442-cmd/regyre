[简体中文](README.md)

# regyre

regyre is a local workspace for creating chronicles and recording sourced baseline events.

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

## Read and record

Create a book from the bookshelf, then add events at the end of its history. An event can include a date or version, a source note, and a link. Copy an event link to reopen its book, branch, and event directly. See the [regyre glossary](docs/development/GLOSSARY.en.md) for terminology.

Fork from any visible event by giving the branch a name and a hypothesis. The child inherits the history through the fork point, and the parent and child can advance independently. An append can include multiple events and explanations of their causal links.

Open the graph from the reader to explore all branches in the book. Solid lines connect predecessors, and dashed lines show causal links. Select an event to see its text, sources, and causal explanations, fork from it, or return to the reader.

The bookshelf remembers your reading position in this browser. The latest append link opens the last event successfully added on the server. Older books with just one writing branch use its head. When the order of older writes is uncertain, the bookshelf offers a baseline link.

Choose “比较后续” at a fork point in the reader or graph to compare the original branch with a child, or two children with each other. The shared history appears once. Continue on either side or copy its agent handoff instructions.

## Connect an external agent

From the reader or graph, choose “交给 Agent 续写” and copy the instructions to an agent with credentials configured. Continuations start at the branch head. To explore a different history after an earlier event, fork there first. If the head has advanced, review the additions before proceeding.

In local mode, connect from the same machine to `http://127.0.0.1:8080/mcp` over Streamable HTTP. The following command adds regyre to Claude Code. Use the same address and transport in another MCP client.

```sh
claude mcp add --transport http regyre http://127.0.0.1:8080/mcp
```

> Use regyre to find “branch name” in “book title,” then read its hypothesis and history. Use the sources to write a continuation and distinguish the evidence from the speculation. Submit the events and causal links from the head you read. On conflict, read the context again before submitting.

Open the returned reader links in a browser. MCP and the bookshelf use the same database. Go binds to loopback. Local mode trusts users on the same machine, and private hosting uses a [trusted gateway](docs/development/DEPLOYMENT.en.md).

See the [HTTP and MCP API](docs/development/API.en.md) for inputs and errors, the [architecture](docs/development/ARCHITECTURE.en.md) for components and persistence, and the [engineering guide](AGENTS.md#verify) for verification commands.

## Stop

Press Ctrl+C in the Go service and frontend development terminals. Run `docker compose stop` to stop PostgreSQL and preserve the data volume.
