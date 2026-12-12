import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { expect, test } from "@playwright/test";

import { startHostedRegyre } from "./server.mjs";

function parseJSON(response) {
  return JSON.parse(response.body.toString("utf8"));
}

function ownerHeaders(server, overrides = {}) {
  return {
    Host: server.originHost,
    "X-Regyre-Gateway-Secret": server.gatewaySecret,
    "X-Regyre-Client": "owner",
    ...overrides,
  };
}

function agentHeaders(server, overrides = {}) {
  return {
    Host: server.originHost,
    "X-Regyre-Gateway-Secret": server.gatewaySecret,
    "X-Regyre-Client": "agent",
    ...overrides,
  };
}

async function connectMcp(endpoint, suffix) {
  const client = new Client(
    {
      name: `regyre-p7-${suffix}`,
      version: "1.0.0",
    },
    { capabilities: {} },
  );
  const transport = new StreamableHTTPClientTransport(new URL(endpoint));
  await client.connect(transport);
  return client;
}

async function connectFailure(endpoint, suffix) {
  const client = await connectMcp(endpoint, suffix).catch((error) => error);
  if (!(client instanceof Error)) {
    await client.close();
    throw new Error("MCP connection unexpectedly succeeded.");
  }
  return client;
}

async function callSuccess(client, name, args) {
  const result = await client.callTool({
    name,
    arguments: args,
  });
  assert.notEqual(result.isError, true, `${name} returned IsError`);
  assert.equal(typeof result.structuredContent, "object");
  return result.structuredContent;
}

function expectPublicReaderURL(value, server, bookId, branchId, eventId) {
  const target = new URL(value);
  expect(target.origin).toBe(server.publicOrigin);
  expect(target.pathname).toBe(`/books/${bookId}`);
  expect(target.searchParams.get("branch")).toBe(branchId);
  if (eventId) {
    expect(target.searchParams.get("event")).toBe(eventId);
  }
}

test("P7 hosted gateway, identity, browser writes, and MCP links", async ({
  page,
}, testInfo) => {
  let server;
  let client;

  try {
    await test.step("start hosted Go behind a loopback gateway", async () => {
      server = await startHostedRegyre();
      expect(server.publicOrigin).toBe("https://reader.example.test");
      expect(server.originHost).toBe("origin.example.test");
    });

    const matrix = await test.step("enforce Host, gateway, identity, and Origin", async () => {
      const statuses = {};
      const ready = await server.request("/readyz", {
        headers: ownerHeaders(server),
      });
      expect(ready.status).toBe(200);
      expect(parseJSON(ready)).toEqual({ ready: true });

      const books = await server.request("/api/books", {
        headers: ownerHeaders(server),
      });
      expect(books.status).toBe(200);

      const wrongOrigin = await server.request("/api/books", {
        method: "POST",
        headers: ownerHeaders(server, {
          Origin: "https://attacker.example.test",
          "Content-Type": "application/json",
        }),
        body: "{}",
      });
      expect(wrongOrigin.status).toBe(403);
      statuses.wrongAPIOrigin = wrongOrigin.status;

      const missingOrigin = await server.request("/api/books", {
        method: "POST",
        headers: ownerHeaders(server, {
          "Content-Type": "application/json",
        }),
        body: "{}",
      });
      expect(missingOrigin.status).toBe(403);
      statuses.missingAPIOrigin = missingOrigin.status;

      const wrongMCPOrigin = await server.request("/mcp", {
        method: "POST",
        headers: agentHeaders(server, {
          Origin: "https://attacker.example.test",
          "Content-Type": "application/json",
        }),
        body: "{}",
      });
      expect(wrongMCPOrigin.status).toBe(403);
      statuses.wrongMCPOrigin = wrongMCPOrigin.status;

      const wrongHost = await server.request("/readyz", {
        headers: ownerHeaders(server, {
          Host: "wrong.example.test",
        }),
      });
      expect(wrongHost.status).toBe(403);
      statuses.wrongHost = wrongHost.status;

      const agentReadiness = await server.request("/readyz", {
        headers: agentHeaders(server),
      });
      expect(agentReadiness.status).toBe(403);
      statuses.agentReadiness = agentReadiness.status;

      const agentAPI = await server.request("/api/books", {
        headers: agentHeaders(server),
      });
      expect(agentAPI.status).toBe(403);
      statuses.agentAPI = agentAPI.status;

      const missingIdentity = await server.request("/readyz", {
        headers: {
          Host: server.originHost,
          "X-Regyre-Gateway-Secret": server.gatewaySecret,
        },
      });
      expect(missingIdentity.status).toBe(403);
      statuses.missingIdentity = missingIdentity.status;

      for (const [path, method] of [["/api/books", "GET"], ["/mcp", "POST"]]) {
        const missingGateway = await server.request(path, {
          method,
          headers: {
            Host: server.originHost,
            "X-Regyre-Client": method === "GET" ? "owner" : "agent",
            ...(method === "POST" ? { "Content-Type": "application/json" } : {}),
          },
          body: method === "POST" ? "{}" : undefined,
        });
        expect(missingGateway.status).toBe(401);

        const invalidGateway = await server.request(path, {
          method,
          headers: {
            Host: server.originHost,
            "X-Regyre-Gateway-Secret": "0".repeat(64),
            "X-Regyre-Client": method === "GET" ? "owner" : "agent",
            ...(method === "POST" ? { "Content-Type": "application/json" } : {}),
          },
          body: method === "POST" ? "{}" : undefined,
        });
        expect(invalidGateway.status).toBe(401);
      }
      statuses.missingGateway = 401;
      statuses.invalidGateway = 401;
      return statuses;
    });

    const title = `P7 托管验收 ${randomUUID().slice(0, 8)}`;
    let created;
    let appended;
    let read;

    await test.step("real MCP agent works without Origin and returns HTTPS links", async () => {
      client = await connectMcp(server.endpoint, "valid-agent");
      const tools = await client.listTools();
      expect(tools.tools.map(({ name }) => name)).toEqual(
        expect.arrayContaining([
          "list_books",
          "create_book",
          "fork_branch",
          "read_context",
          "append_events",
        ]),
      );

      created = await callSuccess(client, "create_book", {
        title,
        description: "P7 hosted E2E through the real Streamable HTTP MCP client.",
      });
      const book = created.book;
      const branchId = book.baselineBranchId;
      expectPublicReaderURL(created.readerUrl, server, book.id, branchId);

      appended = await callSuccess(client, "append_events", {
        bookId: book.id,
        branchId,
        expectedHeadId: null,
        operationId: randomUUID(),
        events: [{
          key: "hosted-root",
          title: "托管网关验收记录",
          body: "真实 PostgreSQL、Go 入口和 MCP 客户端共同写入。",
          displayTime: "2026-12-12",
          sources: [],
        }],
      });
      const rootId = appended.eventIds["hosted-root"];
      expect(rootId).toBeTruthy();
      expectPublicReaderURL(appended.readerUrl, server, book.id, branchId, rootId);
      expectPublicReaderURL(
        appended.eventUrls[rootId],
        server,
        book.id,
        branchId,
        rootId,
      );

      read = await callSuccess(client, "read_context", {
        bookId: book.id,
        branchId,
      });
      expect(read.events.map(({ id }) => id)).toContain(rootId);
      expectPublicReaderURL(read.readerUrl, server, book.id, branchId, rootId);
    });

    await test.step("real MCP client rejects the wrong gateway identity", async () => {
      const wrongIdentityGateway = await server.startGateway({
        client: "owner",
      });
      try {
        const failure = await connectFailure(
          wrongIdentityGateway.origin + "/mcp",
          "wrong-identity",
        );
        expect(failure).toMatchObject({ code: 403 });
      } finally {
        await wrongIdentityGateway.stop();
      }
    });

    await test.step("browser writes through the localhost gateway", async () => {
      await page.goto(server.origin, { waitUntil: "domcontentloaded" });
      await expect(
        page.getByRole("heading", { name: "本地书架", exact: true }),
      ).toBeVisible();
      const bookLink = page.getByRole("link", {
        name: `打开《${title}》`,
        exact: true,
      });
      await expect(bookLink).toBeVisible();
      await bookLink.click();

      const eventTitle = "浏览器经网关写入";
      await page.getByLabel("事件标题", { exact: true }).fill(eventTitle);
      await page.getByLabel("事件正文", { exact: true }).fill(
        "浏览器 POST 的 Origin 经本地网关规范化为配置的 HTTPS 公开源。",
      );
      const saved = page.waitForResponse((response) =>
        response.request().method() === "POST" &&
        response.url().includes(
          `/api/books/${created.book.id}/branches/${created.book.baselineBranchId}/events`,
        ),
      );
      await page.getByRole("button", { name: "保存事件", exact: true }).click();
      expect((await saved).status()).toBe(201);
      await expect(
        page.getByRole("heading", { name: eventTitle, exact: true }),
      ).toBeVisible();
      await page.screenshot({ path: testInfo.outputPath("hosted-reader.png") });
    });

    await writeFile(testInfo.outputPath("summary.json"), JSON.stringify({
      publicOrigin: server.publicOrigin,
      originHost: server.originHost,
      headerMatrix: matrix,
      book: {
        id: created.book.id,
        baselineBranchId: created.book.baselineBranchId,
        rootEventId: appended.eventIds["hosted-root"],
        readerUrl: read.readerUrl,
      },
    }, null, 2));
  } finally {
    if (client) {
      await client.close();
    }
    if (server) {
      await server.stop();
    }
  }
});
