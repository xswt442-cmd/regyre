import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { expect, test } from "./fixtures.mjs";

import { startHostedRegyre } from "./server.mjs";

const viewportMatrix = [
  { id: "desktop", width: 1440, height: 900 },
  { id: "narrow", width: 390, height: 844 },
];

async function prepareForScreenshot(page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(resolve));
    });
  });
}

async function captureViewportMatrix(page, testInfo, name, beforeCapture) {
  const measurements = [];

  for (const viewport of viewportMatrix) {
    await page.setViewportSize({
      width: viewport.width,
      height: viewport.height,
    });
    await beforeCapture?.(page, viewport);
    await prepareForScreenshot(page);
    const overflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    );
    expect(
      overflow,
      `${name} ${viewport.id} horizontal overflow`,
    ).toBeLessThanOrEqual(1);
    const filename = `${name}-${viewport.id}.png`;
    await page.screenshot({
      path: testInfo.outputPath(filename),
      animations: "disabled",
    });
    measurements.push({ viewport: viewport.id, overflow });
  }

  await page.setViewportSize({ width: 1440, height: 900 });
  return measurements;
}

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
  browserErrors,
}, testInfo) => {
  browserErrors.allowConsoleError(/status of 401/);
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
      expect(anonymousBooks.status).toBe(200);
      expect(parseJSON(anonymousBooks)).toEqual({ books: [] });

      const anonymousWrite = await server.gatewayRequest("/api/books", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: server.publicOrigin,
        },
        body: JSON.stringify({ title: "Anon", description: "" }),
      });
      expect(anonymousWrite.status).toBe(401);
      statuses.anonymousAPI = anonymousWrite.status;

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
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(server.origin, { waitUntil: "domcontentloaded" });
      await expect(
        page.getByRole("heading", { name: "公开书架", exact: true }),
      ).toBeVisible();
      await expect(page.locator(".brand-name")).toHaveText("REGYRE");
      await page.getByRole("button", { name: "外观", exact: true }).click();
      const popoverBox = await page.locator(".appearance-popover").boundingBox();
      assert.ok(popoverBox && popoverBox.x >= 0, `popover clipped on left: ${JSON.stringify(popoverBox)}`);
      assert.ok(popoverBox && popoverBox.x + popoverBox.width <= 390, `popover overflowed right: ${JSON.stringify(popoverBox)}`);
      assert.ok(popoverBox && popoverBox.y + popoverBox.height <= 844, `popover clipped vertically: ${JSON.stringify(popoverBox)}`);
      await page.keyboard.press("Escape");
      await page.setViewportSize({ width: 1280, height: 800 });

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
        page.getByRole("heading", { name: "托管书架", exact: true }),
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
        const write = await fetch("/api/books", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title: "Anon", description: "" }),
        });
        return {
          logout: logout.status,
          session: session.status,
          books: books.status,
          write: write.status,
        };
      });
      expect(logoutMatrix).toEqual({
        logout: 204,
        session: 401,
        books: 200,
        write: 401,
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

test("P4 hosted anonymous empty home, public-only read, private 404, and owner login", async ({
  page,
  request,
  browserErrors,
}, testInfo) => {
  browserErrors.allowConsoleError(/status of (401|404)/);
  let server;
  let client;
  const matrix = {};

  try {
    server = await startHostedRegyre();
    client = await connectMcp(server.endpoint, "p4-hosted-seed");

    const privateCreated = await callSuccess(client, "create_book", {
      title: "P4 私密史书",
      description: "不应暴露给匿名访客",
    });

    await page.goto(server.origin, { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("heading", { name: "暂无公开史书", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "维护者登录", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "新建史书", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "导入史书（JSON）", exact: true })).toHaveCount(0);
    await expect(page.getByText("P4 私密史书")).toHaveCount(0);
    await expect(page.locator(".state-panel--empty p")).toHaveCount(0);
    matrix.emptyHome = await captureViewportMatrix(
      page,
      testInfo,
      "p4-anonymous-empty-home",
    );

    await page.goto(`${server.origin}/books/${privateCreated.book.id}`, { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("heading", { name: "无法打开史书" })).toBeVisible();

    await page.goto(server.origin, { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: "维护者登录", exact: true }).click();
    await page.getByLabel("邮箱", { exact: true }).fill(server.ownerEmail);
    await page.getByLabel("密码", { exact: true }).fill(server.ownerPassword);
    await page.getByRole("dialog").getByRole("button", { name: "登录", exact: true }).click();

    await expect(page.getByRole("button", { name: "退出登录", exact: true })).toBeVisible();
    await expect(page.getByText("P4 私密史书")).toBeVisible();

    const publicCreated = await callSuccess(client, "create_book", {
      title: "P4 公开史书",
      description: "匿名只读可见",
    });
    const appended = await callSuccess(client, "append_events", {
      bookId: publicCreated.book.id,
      branchId: publicCreated.book.baselineBranchId,
      operationId: "p4-pub-1",
      expectedRevision: 1,
      expectedHeadId: null,
      events: [
        {
          key: "pub-e1",
          title: "公开起点",
          body: "公开正文内容。",
          sources: [],
        },
      ],
    });
    const publicFork = await callSuccess(client, "fork_branch", {
      bookId: publicCreated.book.id,
      parentBranchId: publicCreated.book.baselineBranchId,
      eventId: appended.headEventId,
      name: "公开推演",
      hypothesis: "公开推演假设",
    });
    await callSuccess(client, "append_events", {
      bookId: publicCreated.book.id,
      branchId: publicCreated.book.baselineBranchId,
      operationId: randomUUID(),
      expectedRevision: 1,
      expectedHeadId: appended.headEventId,
      events: [{
        key: "pub-baseline",
        title: "公开基线后续",
        body: "公开基线分支继续记录。",
        sources: [],
      }],
    });
    await callSuccess(client, "append_events", {
      bookId: publicCreated.book.id,
      branchId: publicFork.branch.id,
      operationId: randomUUID(),
      expectedRevision: 1,
      expectedHeadId: appended.headEventId,
      events: [{
        key: "pub-fork",
        title: "公开推演后续",
        body: "公开推演分支独立记录。",
        sources: [],
      }],
      causality: [{
        source: { eventId: appended.headEventId },
        targetKey: "pub-fork",
        explanation: "公开起点影响推演后续。",
      }],
    });

    await page.goto(`${server.origin}/books/${publicCreated.book.id}`, { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: "维护史书", exact: true }).click();
    await page.getByLabel("可见性", { exact: true }).selectOption("public");
    await page.getByRole("button", { name: "保存史书", exact: true }).click();
    await expect(page.getByText("史书信息已保存。")).toBeVisible();

    await page.getByRole("button", { name: "退出登录", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "维护者登录", exact: true }),
    ).toBeVisible();
    await page.goto(server.origin, { waitUntil: "domcontentloaded" });
    await expect(page.getByText("P4 公开史书")).toBeVisible();
    await expect(page.getByText("P4 私密史书")).toHaveCount(0);
    matrix.publicShelf = await captureViewportMatrix(
      page,
      testInfo,
      "p4-anonymous-public-shelf",
    );

    await page.getByRole("link", { name: /打开《P4 公开史书》/ }).click();
    await expect(page.getByRole("heading", { name: "公开起点", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "维护史书", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "修订事件", exact: true })).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "从此事件分叉", exact: true }),
    ).toHaveCount(0);
    await expect(page.getByRole("button", { name: "保存事件", exact: true })).toHaveCount(0);
    matrix.publicReader = await captureViewportMatrix(
      page,
      testInfo,
      "p4-anonymous-public-reader",
    );

    await page.getByRole("link", { name: "关系图", exact: true }).click();
    await expect(page.locator(".graph-viewport")).toBeVisible();
    await expect(page.getByRole("button", { name: "交给 Agent 续写", exact: true })).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "从此事件分叉", exact: true }),
    ).toHaveCount(0);
    matrix.publicGraph = await captureViewportMatrix(
      page,
      testInfo,
      "p4-anonymous-public-graph",
      async (browserPage) => {
        await browserPage.getByRole("button", {
          name: "适配全图",
          exact: true,
        }).click();
      },
    );

    const compareURL = new URL(
      `/books/${publicCreated.book.id}/compare`,
      server.origin,
    );
    compareURL.searchParams.set("anchor", appended.headEventId);
    compareURL.searchParams.set("left", publicCreated.book.baselineBranchId);
    compareURL.searchParams.set("right", publicFork.branch.id);
    await page.goto(compareURL.toString(), { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("heading", { name: "P4 公开史书", exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: "《公开起点》", exact: true })).toBeVisible();
    await expect(page.getByText("公开基线后续", { exact: true })).toBeVisible();
    await expect(page.getByText("公开推演后续", { exact: true })).toBeVisible();
    matrix.publicCompare = await captureViewportMatrix(
      page,
      testInfo,
      "p4-anonymous-public-compare",
    );

    const publicBooks = await server.gatewayRequest("/api/books");
    expect(publicBooks.status).toBe(200);
    expect(parseJSON(publicBooks).books.map(({ id }) => id)).toEqual([
      publicCreated.book.id,
    ]);

    for (const path of [
      `/api/books/${publicCreated.book.id}`,
      `/api/books/${publicCreated.book.id}/graph`,
      `/api/books/${publicCreated.book.id}/branches`,
      `/api/books/${publicCreated.book.id}/branches/${publicCreated.book.baselineBranchId}/context`,
    ]) {
      const response = await server.gatewayRequest(path);
      expect(response.status, path).toBe(200);
    }

    for (const path of [
      `/api/books/${privateCreated.book.id}`,
      `/api/books/${privateCreated.book.id}/graph`,
      `/api/books/${privateCreated.book.id}/branches`,
      `/api/books/${privateCreated.book.id}/branches/${privateCreated.book.baselineBranchId}/context`,
    ]) {
      const response = await server.gatewayRequest(path);
      expect(response.status, path).toBe(404);
      expect(parseJSON(response)).toMatchObject({ code: "not_found" });
    }

    const anonymousWrite = await server.gatewayRequest("/api/books", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: server.publicOrigin,
      },
      body: JSON.stringify({ title: "匿名写入", description: "" }),
    });
    expect(anonymousWrite.status).toBe(401);
    const anonymousExport = await server.gatewayRequest(
      `/api/books/${publicCreated.book.id}/export`,
    );
    expect(anonymousExport.status).toBe(401);

    const anonymousGateway = await server.startGateway({ client: undefined });
    try {
      const anonymousMCP = await request.post(`${anonymousGateway.origin}/mcp`, {
        headers: { "Content-Type": "application/json" },
        data: "{}",
      });
      expect(anonymousMCP.status()).toBe(403);
    } finally {
      await anonymousGateway.stop();
    }

    await page.goto(server.origin, { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: "维护者登录", exact: true }).click();
    await page.getByLabel("邮箱", { exact: true }).fill(server.ownerEmail);
    await page.getByLabel("密码", { exact: true }).fill(server.ownerPassword);
    await page.getByRole("dialog").getByRole("button", { name: "登录", exact: true }).click();
    await expect(page.getByRole("button", { name: "退出登录", exact: true })).toBeVisible();
    await page.goto(`${server.origin}/books/${publicCreated.book.id}`, { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: "维护史书", exact: true }).click();
    await page.getByLabel("可见性", { exact: true }).selectOption("private");
    await page.getByRole("button", { name: "保存史书", exact: true }).click();
    await expect(page.getByText("史书信息已保存。")).toBeVisible();
    await page.getByRole("button", { name: "退出登录", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "维护者登录", exact: true }),
    ).toBeVisible();

    await page.goto(`${server.origin}/books/${publicCreated.book.id}`, {
      waitUntil: "domcontentloaded",
    });
    await expect(page.getByRole("heading", { name: "无法打开史书" })).toBeVisible();
    const retracted = await server.gatewayRequest(
      `/api/books/${publicCreated.book.id}`,
    );
    expect(retracted.status).toBe(404);

    await writeFile(
      testInfo.outputPath("p4-browser-matrix.json"),
      JSON.stringify({
        viewportMatrix,
        screenshots: matrix,
        anonymous: {
          publicList: [publicCreated.book.id],
          privateStatuses: [404, 404, 404, 404],
          writeStatus: anonymousWrite.status,
          exportStatus: anonymousExport.status,
          mcpStatus: 403,
          retractedStatus: retracted.status,
        },
      }, null, 2),
    );
  } finally {
    if (client) {
      await client.close();
    }
    if (server) {
      await server.stop();
    }
  }
});

test("P4 hosted session probe failure exposes retry and recovers", async ({
  page,
  browserErrors,
}, testInfo) => {
  browserErrors.allowConsoleError(/status of (401|500)/);
  let server;
  let failSessionProbe = true;

  try {
    server = await startHostedRegyre();
    await page.route("**/api/session", async (route) => {
      if (
        failSessionProbe &&
        route.request().method() === "GET"
      ) {
        failSessionProbe = false;
        await route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({ code: "unavailable" }),
        });
        return;
      }
      await route.continue();
    });

    await page.goto(server.origin, { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("alert")).toContainText(
      "无法确认当前会话，请检查服务连接。",
    );
    const retry = page.getByRole("button", { name: "重试", exact: true });
    await expect(retry).toBeVisible();
    const screenshots = await captureViewportMatrix(
      page,
      testInfo,
      "p4-session-probe-retry",
    );

    await retry.click();
    await expect(
      page.getByRole("heading", { name: "暂无公开史书", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "维护者登录", exact: true }),
    ).toBeVisible();

    await writeFile(
      testInfo.outputPath("p4-session-recovery.json"),
      JSON.stringify({
        firstProbeStatus: 500,
        retryProbeStatus: 401,
        recoveredMode: "hosted-anonymous",
        screenshots,
      }, null, 2),
    );
  } finally {
    if (server) {
      await server.stop();
    }
  }
});

test("P7 hosted handoff refresh and book maintenance preserve concurrent private visibility and description", async ({
  page,
  context,
  browserErrors,
}) => {
  browserErrors.allowConsoleError(/status of 401/);
  let server;
  let client;

  try {
    server = await startHostedRegyre();
    client = await connectMcp(server.endpoint, "p7-visibility-skew");

    const created = await callSuccess(client, "create_book", {
      title: "P7 并发元数据回归",
      description: "公开时的初始介绍",
    });
    const bookId = created.book.id;
    const baselineId = created.book.baselineBranchId;

    const firstAppend = await callSuccess(client, "append_events", {
      bookId,
      branchId: baselineId,
      operationId: randomUUID(),
      expectedRevision: 1,
      expectedHeadId: null,
      events: [{
        key: "e1",
        title: "初始根事件",
        body: "公开状态下的首个事件。",
        sources: [],
      }],
    });

    await page.goto(server.origin, { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: "维护者登录", exact: true }).click();
    await page.getByLabel("邮箱", { exact: true }).fill(server.ownerEmail);
    await page.getByLabel("密码", { exact: true }).fill(server.ownerPassword);
    await page.getByRole("dialog").getByRole("button", { name: "登录", exact: true }).click();
    await expect(page.getByRole("button", { name: "退出登录", exact: true })).toBeVisible();

    const sessionCookie = (await context.cookies(server.origin)).find(
      ({ name }) => name === "__Host-regyre",
    );
    assert.ok(sessionCookie, "owner session cookie must exist after login");
    const ownerCookieHeader = `${sessionCookie.name}=${sessionCookie.value}`;

    const published = await server.gatewayRequest(`/api/books/${bookId}`, {
      method: "PATCH",
      headers: {
        ...gatewayHeaders(server),
        "Content-Type": "application/json",
        Origin: server.publicOrigin,
        Cookie: ownerCookieHeader,
      },
      body: JSON.stringify({
        title: created.book.title,
        description: "公开时的初始介绍",
        visibility: "public",
        expectedRevision: 1,
      }),
    });
    expect(published.status).toBe(200);

    await page.goto(
      `${server.origin}/books/${bookId}?branch=${baselineId}&event=${firstAppend.headEventId}`,
      { waitUntil: "domcontentloaded" },
    );
    await expect(page.getByRole("heading", { name: "初始根事件", exact: true })).toBeVisible();

    const privatized = await server.gatewayRequest(`/api/books/${bookId}`, {
      method: "PATCH",
      headers: {
        ...gatewayHeaders(server),
        "Content-Type": "application/json",
        Origin: server.publicOrigin,
        Cookie: ownerCookieHeader,
      },
      body: JSON.stringify({
        title: created.book.title,
        description: "并发修改后的私密介绍",
        visibility: "private",
        expectedRevision: 2,
      }),
    });
    expect(privatized.status).toBe(200);

    const secondAppend = await callSuccess(client, "append_events", {
      bookId,
      branchId: baselineId,
      operationId: randomUUID(),
      expectedRevision: 3,
      expectedHeadId: firstAppend.headEventId,
      events: [{
        key: "e2",
        title: "并发追加末尾事件",
        body: "在设为私密后追加的事件。",
        sources: [],
      }],
    });

    await page.getByRole("button", { name: "生成交接", exact: true }).click();
    const newHeadLink = page
      .locator(".agent-handoff__panel")
      .getByRole("link", { name: "《并发追加末尾事件》", exact: true });
    await expect(newHeadLink).toBeVisible();
    await newHeadLink.click();
    await expect(page.getByRole("heading", { name: "并发追加末尾事件", exact: true })).toBeVisible();

    await page.getByRole("button", { name: "维护史书", exact: true }).click();
    await expect(page.getByLabel("可见性", { exact: true })).toHaveValue("private");
    await expect(page.getByLabel("史书介绍", { exact: true })).toHaveValue("并发修改后的私密介绍");

    await page.getByLabel("史书标题", { exact: true }).fill("A 仅修改书名");
    await page.getByRole("button", { name: "保存史书", exact: true }).click();
    await expect(page.getByText("史书信息已保存。")).toBeVisible();

    const anonymousRead = await server.gatewayRequest(`/api/books/${bookId}`);
    expect(anonymousRead.status).toBe(404);

    // Also guard an already-open dirty maintenance form when another update arrives via handoff.
    await page.getByLabel("史书标题", { exact: true }).fill("未提交的标题草稿");
    const concurrentUpdate = await server.gatewayRequest(`/api/books/${bookId}`, {
      method: "PATCH",
      headers: {
        ...gatewayHeaders(server),
        "Content-Type": "application/json",
        Origin: server.publicOrigin,
        Cookie: ownerCookieHeader,
      },
      body: JSON.stringify({
        title: "B 外部改名",
        description: "B 再次更新介绍",
        visibility: "private",
        expectedRevision: 4,
      }),
    });
    expect(concurrentUpdate.status).toBe(200);

    await callSuccess(client, "append_events", {
      bookId,
      branchId: baselineId,
      operationId: randomUUID(),
      expectedRevision: 5,
      expectedHeadId: secondAppend.headEventId,
      events: [{
        key: "e3",
        title: "第三次追加事件",
        body: "验证已打开维护草稿不会盲目覆盖。",
        sources: [],
      }],
    });

    await page.getByRole("button", { name: "更新预览", exact: true }).click();
    const thirdHeadLink = page
      .locator(".agent-handoff__panel")
      .getByRole("link", { name: "《第三次追加事件》", exact: true });
    await expect(thirdHeadLink).toBeVisible();
    await thirdHeadLink.click();

    const maintenancePanel = page.locator("#book-maintenance-panel");
    await expect(maintenancePanel.getByRole("alert").first()).toContainText(
      /外部更新/,
    );
    await expect(page.getByRole("button", { name: "保存史书", exact: true })).toBeDisabled();
    await page.getByRole("button", { name: "载入最新史书信息", exact: true }).click();
    await expect(page.getByLabel("史书标题", { exact: true })).toHaveValue("B 外部改名");
    await expect(page.getByLabel("史书介绍", { exact: true })).toHaveValue("B 再次更新介绍");
  } finally {
    if (client) {
      await client.close();
    }
    if (server) {
      await server.stop();
    }
  }
});

test("Hosted 401 session expiration prompts re-login while preserving composer draft", async ({
  page,
  browserErrors,
}) => {
  browserErrors.allowConsoleError(/status of 401/);
  let server;
  let client;

  try {
    server = await startHostedRegyre();
    client = await connectMcp(server.endpoint, "e2e-hosted-401-draft");
    const created = await callSuccess(client, "create_book", {
      title: `托管 401 草稿保留 ${randomUUID().slice(0, 8)}`,
      description: "会话过期后重新登录不丢失草稿。",
    });
    const book = created.book;

    await page.goto(server.origin, { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: "维护者登录", exact: true }).click();
    const loginDialog = page.getByRole("dialog");
    await loginDialog.getByLabel("邮箱", { exact: true }).fill(server.ownerEmail);
    await loginDialog.getByLabel("密码", { exact: true }).fill(server.ownerPassword);
    await loginDialog.getByRole("button", { name: "登录", exact: true }).click();
    await expect(loginDialog).toHaveCount(0);

    await page.goto(`${server.origin}/books/${book.id}`, {
      waitUntil: "domcontentloaded",
    });

    const composer = page.locator(".composer");
    await expect(composer).toBeVisible();
    const draftTitle = "会话过期后仍应保留的标题";
    const draftBody = "重新登录后直接再次提交即可保存。";
    await composer.getByLabel("事件标题", { exact: true }).fill(draftTitle);
    await composer.getByLabel("事件正文", { exact: true }).fill(draftBody);

    // Rotate owner session epoch via a second login + DELETE /api/session.
    const secondLogin = await server.gatewayRequest("/api/session", {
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
    expect(secondLogin.status).toBe(204);
    const cookieHeader = parseOwnerCookie(secondLogin);
    const logoutResponse = await server.gatewayRequest("/api/session", {
      method: "DELETE",
      headers: {
        Cookie: cookieHeader,
        Origin: server.publicOrigin,
      },
    });
    expect(logoutResponse.status).toBe(204);

    // Submitting with the expired cookie returns 401 and opens OwnerLoginDialog.
    await composer.getByRole("button", { name: "保存事件", exact: true }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await expect(composer.getByLabel("事件标题", { exact: true })).toHaveValue(draftTitle);
    await expect(composer.getByLabel("事件正文", { exact: true })).toHaveValue(draftBody);

    // Re-login in place and submit the preserved draft.
    const reloginDialog = page.getByRole("dialog");
    await reloginDialog.getByLabel("邮箱", { exact: true }).fill(server.ownerEmail);
    await reloginDialog.getByLabel("密码", { exact: true }).fill(server.ownerPassword);
    await reloginDialog.getByRole("button", { name: "登录", exact: true }).click();
    await expect(reloginDialog).toHaveCount(0);

    await expect(composer.getByLabel("事件标题", { exact: true })).toHaveValue(draftTitle);
    await expect(composer.getByLabel("事件正文", { exact: true })).toHaveValue(draftBody);
    await composer.getByRole("button", { name: "保存事件", exact: true }).click();
    await expect(page.getByRole("heading", { name: draftTitle, exact: true })).toBeVisible();
  } finally {
    if (client) {
      await client.close();
    }
    if (server) {
      await server.stop();
    }
  }
});
