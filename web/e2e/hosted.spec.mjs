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

function gatewayHeaders(server, overrides = {}) {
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

function parseOwnerCookie(response) {
  const values = response.headers["set-cookie"];
  const cookies = Array.isArray(values) ? values : values ? [values] : [];
  const cookie = cookies.find((value) => value.startsWith("__Host-regyre="));
  assert.ok(cookie, "login did not set __Host-regyre");

  const [pair, ...rawAttributes] = cookie.split(";").map((value) => value.trim());
  const separator = pair.indexOf("=");
  const name = pair.slice(0, separator);
  const value = pair.slice(separator + 1);
  const attributes = new Map(rawAttributes.map((attribute) => {
    const index = attribute.indexOf("=");
    if (index === -1) {
      return [attribute.toLowerCase(), ""];
    }
    return [
      attribute.slice(0, index).toLowerCase(),
      attribute.slice(index + 1),
    ];
  }));

  assert.equal(name, "__Host-regyre");
  assert.ok(value);
  assert.equal(attributes.has("secure"), true);
  assert.equal(attributes.has("httponly"), true);
  assert.equal(attributes.get("samesite"), "Lax");
  assert.equal(attributes.get("path"), "/");
  assert.equal(attributes.has("domain"), false);
  return pair;
}

test("P7 hosted gateway, owner session, browser writes, and MCP links", async ({
  context,
  page,
}, testInfo) => {
  let server;
  let client;
  let ownerCookie;

  try {
    await test.step("start hosted Go behind a loopback gateway", async () => {
      server = await startHostedRegyre();
      expect(server.publicOrigin).toBe("https://reader.example.test");
      expect(server.originHost).toBe("origin.example.test");
      assert.equal(server.ownerPassword.length, 20);
    });

    const matrix = await test.step("enforce Host, gateway, session, and Origin", async () => {
      const statuses = {};
      const ready = await server.request("/readyz", {
        headers: gatewayHeaders(server),
      });
      expect(ready.status).toBe(200);
      expect(parseJSON(ready)).toEqual({ ready: true });

      const anonymousBooks = await server.gatewayRequest("/api/books");
      expect(anonymousBooks.status).toBe(401);
      statuses.anonymousAPI = anonymousBooks.status;

      const wrongOrigin = await server.request("/api/session", {
        method: "POST",
        headers: gatewayHeaders(server, {
          Origin: "https://attacker.example.test",
          "Content-Type": "application/json",
        }),
        body: JSON.stringify({
          email: server.ownerEmail,
          password: server.ownerPassword,
        }),
      });
      expect(wrongOrigin.status).toBe(403);
      statuses.wrongSessionOrigin = wrongOrigin.status;

      const missingOrigin = await server.request("/api/session", {
        method: "POST",
        headers: gatewayHeaders(server, {
          "Content-Type": "application/json",
        }),
        body: JSON.stringify({
          email: server.ownerEmail,
          password: server.ownerPassword,
        }),
      });
      expect(missingOrigin.status).toBe(403);
      statuses.missingSessionOrigin = missingOrigin.status;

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
        headers: gatewayHeaders(server, {
          Host: "wrong.example.test",
        }),
      });
      expect(wrongHost.status).toBe(403);
      statuses.wrongHost = wrongHost.status;

      for (const [path, method] of [
        ["/readyz", "GET"],
        ["/api/books", "GET"],
        ["/api/session", "GET"],
        ["/mcp", "POST"],
      ]) {
        const isMCP = path === "/mcp";
        const clientHeaders = isMCP
          ? {
              "X-Regyre-Client": "agent",
              "Content-Type": "application/json",
            }
          : {
              "X-Regyre-Client": "owner",
            };
        const missingGateway = await server.request(path, {
          method,
          headers: {
            Host: server.originHost,
            ...clientHeaders,
          },
          body: isMCP ? "{}" : undefined,
        });
        expect(missingGateway.status).toBe(401);

        const invalidGateway = await server.request(path, {
          method,
          headers: {
            Host: server.originHost,
            "X-Regyre-Gateway-Secret": "0".repeat(64),
            ...clientHeaders,
          },
          body: isMCP ? "{}" : undefined,
        });
        expect(invalidGateway.status).toBe(401);
      }
      statuses.missingGateway = 401;
      statuses.invalidGateway = 401;
      return statuses;
    });

    const sessionMatrix = await test.step("authenticate, inspect, and reject owner sessions", async () => {
      const statuses = {};
      const anonymousSession = await server.gatewayRequest("/api/session");
      expect(anonymousSession.status).toBe(401);
      statuses.anonymousSession = anonymousSession.status;

      const invalidSession = await server.gatewayRequest("/api/session", {
        headers: {
          Cookie: "__Host-regyre=invalid",
        },
      });
      expect(invalidSession.status).toBe(401);
      statuses.invalidSession = invalidSession.status;

      const wrongPassword = server.ownerPassword === "0".repeat(20)
        ? "1".repeat(20)
        : "0".repeat(20);
      for (const credentials of [
        {
          email: `other-${server.ownerEmail}`,
          password: server.ownerPassword,
        },
        {
          email: server.ownerEmail,
          password: wrongPassword,
        },
      ]) {
        const rejected = await server.gatewayRequest("/api/session", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: server.publicOrigin,
          },
          body: JSON.stringify(credentials),
        });
        expect(rejected.status).toBe(401);
      }
      statuses.rejectedCredentials = 401;

      const login = await server.gatewayRequest("/api/session", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: server.publicOrigin,
        },
        body: JSON.stringify({
          email: server.ownerEmail,
          password: server.ownerPassword,
        }),
      });
      expect(login.status).toBe(204);
      ownerCookie = parseOwnerCookie(login);
      statuses.login = login.status;

      const currentSession = await server.gatewayRequest("/api/session", {
        headers: {
          Cookie: ownerCookie,
        },
      });
      expect(currentSession.status).toBe(204);
      statuses.currentSession = currentSession.status;

      const books = await server.gatewayRequest("/api/books", {
        headers: {
          Cookie: ownerCookie,
        },
      });
      expect(books.status).toBe(200);
      statuses.ownerAPI = books.status;

      const wrongOrigin = await server.request("/api/books", {
        method: "POST",
        headers: gatewayHeaders(server, {
          Cookie: ownerCookie,
          Origin: "https://attacker.example.test",
          "Content-Type": "application/json",
        }),
        body: "{}",
      });
      expect(wrongOrigin.status).toBe(403);
      statuses.wrongAPIOrigin = wrongOrigin.status;

      const missingOrigin = await server.request("/api/books", {
        method: "POST",
        headers: gatewayHeaders(server, {
          Cookie: ownerCookie,
          "Content-Type": "application/json",
        }),
        body: "{}",
      });
      expect(missingOrigin.status).toBe(403);
      statuses.missingAPIOrigin = missingOrigin.status;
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
          "update_book",
          "update_branch",
          "update_event",
          "delete_branch",
          "delete_book",
          "export_book",
          "import_book",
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
        expectedRevision: book.revision,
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
        expectedRevision: book.revision,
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

    let logoutMatrix;
    await test.step("browser session writes and logs out through the loopback gateway", async () => {
      await page.goto(server.origin, { waitUntil: "domcontentloaded" });
      const loginStatus = await page.evaluate(async ({ email, password }) => {
        const response = await fetch("/api/session", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ email, password }),
        });
        return response.status;
      }, {
        email: server.ownerEmail,
        password: server.ownerPassword,
      });
      expect(loginStatus).toBe(204);

      const browserCookie = (await context.cookies(server.origin)).find(
        ({ name }) => name === "__Host-regyre",
      );
      assert.ok(browserCookie, "browser did not store __Host-regyre");
      assert.equal(browserCookie.secure, true);
      assert.equal(browserCookie.httpOnly, true);
      assert.equal(browserCookie.sameSite, "Lax");
      assert.equal(browserCookie.path, "/");

      await page.reload({ waitUntil: "domcontentloaded" });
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

      logoutMatrix = await page.evaluate(async () => {
        const logout = await fetch("/api/session", { method: "DELETE" });
        const session = await fetch("/api/session");
        const books = await fetch("/api/books");
        return {
          logout: logout.status,
          session: session.status,
          books: books.status,
        };
      });
      expect(logoutMatrix).toEqual({
        logout: 204,
        session: 401,
        books: 401,
      });
      expect(
        (await context.cookies(server.origin)).some(
          ({ name }) => name === "__Host-regyre",
        ),
      ).toBe(false);
    });

    await writeFile(testInfo.outputPath("summary.json"), JSON.stringify({
      publicOrigin: server.publicOrigin,
      originHost: server.originHost,
      headerMatrix: matrix,
      sessionMatrix,
      logoutMatrix,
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
