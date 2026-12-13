import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { callSuccess, connectMcp, resumeMcp, seedMcp } from "./mcp-flow.mjs";
import { startRegyre } from "./server.mjs";

const button = (page, name) =>
  page.getByRole("button", { name, exact: true });

const p5EvidenceDirectory = fileURLToPath(
  new URL("../../testplace/v0.0.2/p5/", import.meta.url),
);
const p5ViewportMatrix = [
  { id: "desktop", width: 1440, height: 900 },
  { id: "narrow", width: 390, height: 844 },
];

async function capture(page, testInfo, name) {
  const path = testInfo.outputPath(name);
  await page.screenshot({ path });
  return path;
}

async function prepareP5Screenshot(page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(resolve));
    });
  });
}

async function captureP5Evidence(page, name) {
  await mkdir(p5EvidenceDirectory, { recursive: true });
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
  });
  await prepareP5Screenshot(page);
  await page.screenshot({
    path: join(p5EvidenceDirectory, name),
    animations: "disabled",
  });
}

async function p5VisualMetrics(page) {
  return page.evaluate(() => {
    const root = document.documentElement;
    const rootStyle = getComputedStyle(root);
    const bodyStyle = getComputedStyle(document.body);
    const graphStyle = getComputedStyle(
      document.querySelector(".graph-viewport"),
    );
    const probe = document.createElement("span");
    document.body.append(probe);

    function channels(value) {
      probe.style.color = value.trim();
      const computed = getComputedStyle(probe).color;
      const match = /^rgba?\(([^)]+)\)$/.exec(computed);
      if (!match) {
        throw new Error(`Cannot parse color: ${value}`);
      }
      const [red, green, blue] = match[1]
        .split(/[\s,/]+/)
        .slice(0, 3)
        .map(Number);
      return [red, green, blue];
    }

    function luminance(color) {
      const [red, green, blue] = channels(color).map((channel) => {
        const value = channel / 255;
        return value <= 0.04045
          ? value / 12.92
          : ((value + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
    }

    function contrast(left, right) {
      const first = luminance(left);
      const second = luminance(right);
      return (Math.max(first, second) + 0.05) /
        (Math.min(first, second) + 0.05);
    }

    const pageBackground = rootStyle.getPropertyValue("--bg-page");
    const surfaceBackground = rootStyle.getPropertyValue("--bg-surface");
    const tintBackground = rootStyle.getPropertyValue("--bg-tint");
    const primaryText = rootStyle.getPropertyValue("--text-primary");
    const mutedText = rootStyle.getPropertyValue("--text-muted");
    const accentPrimaryDeep = rootStyle.getPropertyValue("--accent-primary-deep");
    const accentSecondary = rootStyle.getPropertyValue("--accent-secondary");
    const result = {
      classes: [...root.classList],
      themeColor: document
        .querySelector('meta[name="theme-color"]')
        ?.getAttribute("content"),
      bodyBackground: bodyStyle.backgroundColor,
      graphBackground: graphStyle.backgroundColor,
      primaryOnPage: contrast(primaryText, pageBackground),
      primaryOnSurface: contrast(primaryText, surfaceBackground),
      mutedOnSurface: contrast(mutedText, surfaceBackground),
      accentOnTint: contrast(accentPrimaryDeep, tintBackground),
      causalOnPage: contrast(accentSecondary, pageBackground),
      pageOverflow: root.scrollWidth - root.clientWidth,
    };
    probe.remove();
    return result;
  });
}

async function fetchGraph(request, origin, bookId) {
  const response = await request.get(
    `${origin}/api/books/${encodeURIComponent(bookId)}/graph`,
  );
  expect(response.ok()).toBe(true);
  return response.json();
}

function eventTitle(graph, eventId) {
  return graph.events.find((event) => event.id === eventId)?.title ?? null;
}

function branchName(graph, branchId) {
  return graph.branches.find((branch) => branch.id === branchId)?.name ?? null;
}

function digest(value) {
  return createHash("sha256").update(value).digest("hex");
}

function graphSignature(graph) {
  return {
    book: {
      title: graph.book.title,
      description: graph.book.description,
    },
    branches: graph.branches
      .map((branch) => ({
        name: branch.name,
        hypothesis: branch.hypothesis,
        baseline: branch.baseline,
        parent: branchName(graph, branch.parentBranchId),
        forkEvent: eventTitle(graph, branch.forkEventId),
        headEvent: eventTitle(graph, branch.headEventId),
      }))
      .sort((left, right) => left.name.localeCompare(right.name)),
    events: graph.events
      .map((event) => ({
        branch: branchName(graph, event.branchId),
        predecessor: eventTitle(graph, event.predecessorId),
        title: event.title,
        body: digest(event.body),
        displayTime: event.displayTime ?? "",
        sources: event.sources,
        kind: event.kind,
      }))
      .sort((left, right) => left.title.localeCompare(right.title)),
    causality: graph.causality
      .map((edge) => ({
        source: eventTitle(graph, edge.sourceEventId),
        target: eventTitle(graph, edge.targetEventId),
        explanation: edge.explanation,
      }))
      .sort((left, right) =>
        `${left.source}:${left.target}`.localeCompare(
          `${right.source}:${right.target}`,
        ),
      ),
  };
}

function assertRevision(value) {
  expect(Number.isSafeInteger(value)).toBe(true);
  expect(value).toBeGreaterThanOrEqual(1);
  return value;
}

async function appendP2Events(
  client,
  {
    bookId,
    branchId,
    expectedRevision,
    expectedHeadId,
    events,
    causality = [],
  },
) {
  return callSuccess(client, "append_events", {
    bookId,
    branchId,
    expectedRevision,
    expectedHeadId,
    operationId: randomUUID(),
    events,
    causality,
  });
}

async function callMCPFailure(client, name, args) {
  const result = await client.callTool({ name, arguments: args });
  expect(result.isError).toBe(true);
  expect(result.structuredContent).toEqual(expect.any(Object));
  return result.structuredContent;
}

async function seedP2Book(client, title, { largeBody = false } = {}) {
  const created = await callSuccess(client, "create_book", {
    title,
    description: "P2 真实双客户端、维护、导入导出与跨页验收。",
  });
  const book = created.book;
  const revision = assertRevision(book.revision);
  const rootAppend = await appendP2Events(client, {
    bookId: book.id,
    branchId: book.baselineBranchId,
    expectedRevision: revision,
    expectedHeadId: null,
    events: [{
      key: "root",
      title: "共享修订起点",
      body: "这是两条分支共享的原始正文。",
      displayTime: "2026-12-13",
      sources: [{
        label: "原始来源",
        url: "https://example.test/original-source",
      }],
    }],
  });
  const rootId = rootAppend.eventIds.root;
  const fork = await callSuccess(client, "fork_branch", {
    bookId: book.id,
    parentBranchId: book.baselineBranchId,
    eventId: rootId,
    name: "保留旧路径",
    hypothesis: "保留旧路径时，后续记录保持独立。",
  });
  const baselineTail = await appendP2Events(client, {
    bookId: book.id,
    branchId: book.baselineBranchId,
    expectedRevision: revision,
    expectedHeadId: rootId,
    events: [{
      key: "baseline-tail",
      title: "基线后续",
      body: "基线在共享起点之后继续。",
      sources: [],
    }],
  });
  const childTail = await appendP2Events(client, {
    bookId: book.id,
    branchId: fork.branch.id,
    expectedRevision: revision,
    expectedHeadId: rootId,
    events: [{
      key: "child-tail",
      title: "旧路径后续",
      body: "旧路径从同一共享起点继续。",
      sources: [],
    }],
    causality: [{
      source: { eventId: rootId },
      targetKey: "child-tail",
      explanation: "共享起点直接影响旧路径的后续判断。",
    }],
  });
  let largeEventId = null;
  if (largeBody) {
    let expectedHeadId = baselineTail.headEventId;
    for (let index = 1; index <= 14; index += 1) {
      const large = await appendP2Events(client, {
        bookId: book.id,
        branchId: book.baselineBranchId,
        expectedRevision: revision,
        expectedHeadId,
        events: [{
          key: `large-${index}`,
          title: `大归档记录 ${index}`,
          body: "x".repeat(90_000),
          sources: [],
        }],
      });
      largeEventId = large.eventIds[`large-${index}`];
      expectedHeadId = large.headEventId;
    }
  }

  return {
    book,
    revision,
    rootId,
    rootTitle: "共享修订起点",
    baselineId: book.baselineBranchId,
    baselineHeadId: baselineTail.headEventId,
    childId: fork.branch.id,
    childName: fork.branch.name,
    childHeadId: childTail.headEventId,
    largeEventId,
  };
}

async function downloadText(page, name) {
  const downloadPromise = page.waitForEvent("download");
  await button(page, name).click();
  const download = await downloadPromise;
  const downloadPath = await download.path();
  expect(downloadPath).toBeTruthy();
  return readFile(downloadPath, "utf8");
}

async function importArchive(page, serverOrigin, archive, filename) {
  await page.goto(serverOrigin, { waitUntil: "domcontentloaded" });
  await page
    .getByRole("button", { name: /^导入史书(?:（JSON）)?$/ })
    .click();
  await page.getByLabel("史书 JSON 文件", { exact: true }).setInputFiles({
    name: filename,
    mimeType: "application/json",
    buffer: Buffer.from(
      typeof archive === "string" ? archive : JSON.stringify(archive),
    ),
  });
  const responsePromise = page.waitForResponse((response) =>
    response.request().method() === "POST" &&
    new URL(response.url()).pathname === "/api/books/import",
  );
  await button(page, "校验并导入").click();
  const response = await responsePromise;
  expect(response.status()).toBe(201);
  const payload = await response.json();
  await page.waitForURL((url) =>
    url.pathname === `/books/${payload.book.id}`,
  );
  return payload;
}

async function openMaintenance(page) {
  const open = page.getByRole("button", {
    name: /^(维护与导出|维护史书)$/,
  });
  const heading = page.getByRole("heading", {
    name: /^(维护与导出|维护史书)$/,
  });
  if (await heading.isVisible()) {
    return;
  }
  await open.waitFor({ state: "visible" });
  await open.click();
  await expect(heading).toBeVisible();
}

function confirmationDialog(page) {
  return page
    .locator(
      ".event-edit__confirmation, .maintenance-danger__confirm",
    )
    .last();
}

async function causalCardIntersections(page, { sourceId, targetIds }) {
  await expect(page.locator(".graph-viewport")).toBeVisible();
  return page.evaluate(({ sourceId, targetIds }) => {
    const cards = [...document.querySelectorAll(".graph-viewport [data-event-id]")];
    const edges = [...document.querySelectorAll('path[data-edge-kind="causal"]')].filter(
      ({ dataset }) => dataset.sourceEventId === sourceId && targetIds.includes(dataset.targetEventId),
    );
    const collisions = [];
    for (const edge of edges) {
      const matrix = edge.getScreenCTM();
      const length = edge.getTotalLength();
      const rectangles = cards.filter(({ dataset }) =>
        dataset.eventId !== sourceId && dataset.eventId !== edge.dataset.targetEventId
      ).map((card) => card.getBoundingClientRect());
      for (let s = 0; s <= length; s += 4) {
        const point = edge.getPointAtLength(s).matrixTransform(matrix);
        if (rectangles.some((rect) =>
          point.x > rect.left && point.x < rect.right &&
          point.y > rect.top && point.y < rect.bottom
        )) {
          collisions.push(edge.dataset.targetEventId);
          break;
        }
      }
    }
    return { edges: edges.length, collisions };
  }, { sourceId, targetIds });
}

async function graphGeometry(page, expectedGraph) {
  const actual = await page.evaluate(() => {
    const viewport = document.querySelector(".graph-viewport");
    const nodes = [
      ...document.querySelectorAll(".graph-viewport [data-event-id]"),
    ];
    const nodesById = new Map(
      nodes.map((node) => [node.dataset.eventId, node]),
    );
    const edges = [
      ...document.querySelectorAll(
        ".graph-viewport path[data-edge-kind]",
      ),
    ].map((path) => {
      const source = nodesById
        .get(path.dataset.sourceEventId)
        ?.getBoundingClientRect();
      const target = nodesById
        .get(path.dataset.targetEventId)
        ?.getBoundingClientRect();
      const matrix = path.getScreenCTM();

      if (!source || !target || !matrix) {
        throw new Error("Graph edge has a missing endpoint.");
      }

      const endpoint = (distance) => {
        const point = path.getPointAtLength(distance);
        return new DOMPoint(point.x, point.y).matrixTransform(matrix);
      };
      const gap = (point, rect) =>
        Math.hypot(
          Math.max(rect.left - point.x, 0, point.x - rect.right),
          Math.max(rect.top - point.y, 0, point.y - rect.bottom),
        );

      return {
        kind: path.dataset.edgeKind,
        source: path.dataset.sourceEventId,
        target: path.dataset.targetEventId,
        gap: Math.max(
          gap(endpoint(0), source),
          gap(endpoint(path.getTotalLength()), target),
        ),
        dash: getComputedStyle(path).strokeDasharray,
      };
    });

    return {
      nodes: nodes.map((node) => node.dataset.eventId),
      edges,
      scrollLeft: viewport.scrollLeft,
      scrollRange: viewport.scrollWidth - viewport.clientWidth,
      pageWidth: document.documentElement.scrollWidth,
      innerWidth,
    };
  });

  const edgeSignature = (edge) =>
    [edge.kind, edge.source, edge.target].join(":");
  const expectedEdges = [
    ...expectedGraph.predecessors.map((edge) =>
      edgeSignature({
        kind: "predecessor",
        source: edge.sourceEventId,
        target: edge.targetEventId,
      }),
    ),
    ...expectedGraph.causality.map((edge) =>
      edgeSignature({
        kind: "causal",
        source: edge.sourceEventId,
        target: edge.targetEventId,
      }),
    ),
  ].sort();
  const actualEdges = actual.edges.map(edgeSignature).sort();

  expect(actual.nodes).toHaveLength(expectedGraph.events.length);
  expect(new Set(actual.nodes).size).toBe(expectedGraph.events.length);
  expect(actualEdges).toEqual(expectedEdges);
  expect(actual.pageWidth).toBeLessThanOrEqual(actual.innerWidth + 1);

  for (const edge of actual.edges) {
    expect(edge.gap, JSON.stringify(edge)).toBeLessThanOrEqual(14);
    expect(edge.dash !== "none").toBe(edge.kind === "causal");
  }

  return actual;
}

test("P6 real MCP, persistence, DAG geometry, and recovery", async ({
  context,
  page,
  request,
}, testInfo) => {
  let server = null;
  let offlineExpected = false;
  let seeded = null;
  let resumed = null;
  let graphData = null;
  let geometryEvidence;
  const unexpectedBrowserErrors = [];

  function watchPage(browserPage) {
    browserPage.on("console", (message) => {
      if (message.type() === "error" && !offlineExpected) {
        unexpectedBrowserErrors.push(
          `${browserPage.url()} console: ${message.text()}`,
        );
      }
    });
    browserPage.on("pageerror", (error) => {
      if (!offlineExpected) {
        unexpectedBrowserErrors.push(
          `${browserPage.url()} pageerror: ${error.message}`,
        );
      }
    });
  }

  async function stopServer() {
    if (!server) {
      return;
    }

    const runningServer = server;
    server = null;
    await runningServer.stop();
  }

  async function startServer() {
    server = await startRegyre();
    return server;
  }

  watchPage(page);
  context.on("page", watchPage);

  try {
    await test.step("empty bookshelf and real MCP seed", async () => {
      const initial = await startServer();
      await page.goto(initial.origin, { waitUntil: "domcontentloaded" });
      await expect(
        page.getByRole("heading", { name: "本地书架", exact: true }),
      ).toBeVisible();
      await expect(
        page.getByRole("heading", { name: "书架还是空的", exact: true }),
      ).toBeVisible();
      await capture(page, testInfo, "empty-shelf.png");

      seeded = await seedMcp(initial.endpoint);
      await page.reload({ waitUntil: "domcontentloaded" });
      await expect(
        page.getByRole("link", {
          name: `打开《${seeded.bookTitle}》`,
          exact: true,
        }),
      ).toBeVisible();

      const graph = await fetchGraph(
        request,
        initial.origin,
        seeded.bookId,
      );
      const baselineOnly = graph.events.find(
        (event) => event.id === seeded.baselineOnlyId,
      );
      const sourcedEvent = graph.events.find((event) => event.id === seeded.rootId);

      expect(baselineOnly).toBeTruthy();
      expect(sourcedEvent).toBeTruthy();

      await page
        .getByRole("link", {
          name: `打开《${seeded.bookTitle}》`,
          exact: true,
        })
        .click();
      await page.getByLabel("分支", { exact: true }).selectOption(seeded.branchId);
      await expect(page.getByLabel("分支", { exact: true })).toHaveValue(
        seeded.branchId,
      );
      await expect(
        page.getByText(seeded.hypothesis, { exact: true }).first(),
      ).toBeVisible();

      const sourcedArticle = page
        .getByRole("article")
        .filter({
          has: page.getByRole("heading", {
            name: sourcedEvent.title,
            exact: true,
          }),
        })
        .first();
      await expect(
        sourcedArticle.getByRole("link", { name: "打开来源", exact: true }),
      ).toHaveAttribute("href", /^https?:\/\//);
      await capture(page, testInfo, "reader-hypothesis.png");

      await page
        .getByLabel("分支", { exact: true })
        .selectOption(seeded.baselineId);
      await expect(
        page.getByRole("heading", {
          name: baselineOnly.title,
          exact: true,
        }),
      ).toBeVisible();
      await expect(
        page.getByText(seeded.hypothesis, { exact: true }),
      ).toHaveCount(0);

      await stopServer();
      const restarted = await startServer();
      resumed = await resumeMcp(
        restarted.endpoint,
        seeded.bookTitle,
      );

      expect(resumed.bookId).toBe(seeded.bookId);
      expect(resumed.baselineId).toBe(seeded.baselineId);
      expect(resumed.branchId).toBe(seeded.branchId);
      expect(resumed.anchorId).toBe(seeded.anchorId);
      expect(resumed.rootId).toBe(seeded.rootId);
      expect(resumed.baselineOnlyId).toBe(seeded.baselineOnlyId);
      expect(resumed.hypothesis).toBe(seeded.hypothesis);

      await page.goto(restarted.origin);
      const row = page.locator(".book-item").filter({ hasText: resumed.bookTitle });
      const latest = row.locator(".book-latest a");
      await expect(latest).toHaveAttribute("href", new URL(resumed.readerUrl).pathname + new URL(resumed.readerUrl).search);
      await expect(row.locator(".book-link")).toHaveAttribute("href", new RegExp(seeded.baselineId));
      await latest.click();
      await button(page, "生成交接").click();
      await button(page, "复制交接指令").click();
      await expect(page.getByText("交接指令已复制。", { exact: true })).toBeVisible();
      const handoff = await page.evaluate(() => navigator.clipboard.readText());
      for (const value of [restarted.endpoint, resumed.bookId, resumed.branchId, resumed.headId, "read_context", "append_events"]) {
        expect(handoff).toContain(value);
      }
      await button(page, "收起").click();
      await expect(
        page.getByRole("heading", {
          name: resumed.bookTitle,
          exact: true,
        }),
      ).toBeVisible();
    });

    expect(seeded).toBeTruthy();
    expect(resumed).toBeTruthy();
    graphData = await fetchGraph(request, server.origin, resumed.bookId);
    expect(graphData.branches.length).toBeGreaterThanOrEqual(3);
    expect(graphData.events.length).toBeGreaterThanOrEqual(12);
    const eventsById = new Map(graphData.events.map((event) => [event.id, event]));
    const spanningEdges = graphData.causality.filter(({ sourceEventId, targetEventId }) => {
      const source = eventsById.get(sourceEventId);
      const target = eventsById.get(targetEventId);
      return source.branchId === target.branchId && target.predecessorId !== source.id;
    });
    expect(spanningEdges.length).toBeGreaterThanOrEqual(2);
    const graphUrl = new URL(
      `/books/${encodeURIComponent(resumed.bookId)}/graph`,
      server.origin,
    );

    await test.step("DAG, deep links, branches, and narrow geometry", async () => {
      const activeBranch = graphData.branches.find(
        (branch) => branch.id === resumed.branchId,
      );
      const selectedEventId = resumed.headId ?? activeBranch?.headEventId;

      expect(activeBranch).toBeTruthy();
      expect(selectedEventId).toBeTruthy();
      graphUrl.searchParams.set(
        "branch",
        activeBranch.id,
      );
      graphUrl.searchParams.set("event", selectedEventId);

      await page.setViewportSize({ width: 1440, height: 900 });
      await page
        .getByRole("link", { name: "关系图", exact: true })
        .click();
      await page.waitForURL(
        (url) =>
          url.pathname === graphUrl.pathname &&
          url.searchParams.get("branch") ===
            graphUrl.searchParams.get("branch") &&
          url.searchParams.get("event") === selectedEventId,
      );

      const detailTitle = page.locator("#graph-detail-title");
      const selectedEvent = graphData.events.find(
        (event) => event.id === selectedEventId,
      );
      expect(selectedEvent).toBeTruthy();
      await expect(detailTitle).toHaveText(selectedEvent.title);
      await expect(page.locator(".graph-detail__event-body")).toHaveText(
        selectedEvent.body,
      );

      await button(page, "放大").click();
      await button(page, "放大").click();
      const viewport = page.locator(".graph-viewport");
      await viewport.scrollIntoViewIfNeeded();
      const viewportBox = await viewport.boundingBox();
      expect(viewportBox).toBeTruthy();

      await page.mouse.move(
        viewportBox.x + viewportBox.width / 2,
        viewportBox.y + viewportBox.height / 2,
      );
      await page.mouse.wheel(-18_000, 0);
      await page.waitForFunction(
        () => document.querySelector(".graph-viewport").scrollLeft <= 5,
      );
      const left = await graphGeometry(page, graphData);

      await page.mouse.wheel(18_000, 0);
      await page.waitForFunction(() => {
        const element = document.querySelector(".graph-viewport");
        return (
          element.scrollLeft + element.clientWidth >=
          element.scrollWidth - 8
        );
      });
      const right = await graphGeometry(page, graphData);
      expect(right.scrollRange).toBeGreaterThan(500);
      expect(right.scrollLeft - left.scrollLeft).toBeGreaterThan(500);
      await capture(page, testInfo, "desktop-graph.png");

      const baselineOnly = graphData.events.find(
        (event) => event.id === seeded.baselineOnlyId,
      );
      expect(baselineOnly).toBeTruthy();

      await page
        .locator(`[data-event-id="${seeded.baselineOnlyId}"]`)
        .press("Enter");
      await page.waitForURL(
        (url) =>
          url.searchParams.get("branch") === seeded.baselineId &&
          url.searchParams.get("event") === seeded.baselineOnlyId,
      );
      await expect(detailTitle).toHaveText(baselineOnly.title);
      await page.goBack();
      await page.waitForURL(
        (url) =>
          url.searchParams.get("branch") === resumed.branchId &&
          url.searchParams.get("event") === selectedEventId,
      );
      await page.goForward();
      await page.waitForURL(
        (url) =>
          url.searchParams.get("branch") === seeded.baselineId &&
          url.searchParams.get("event") === seeded.baselineOnlyId,
      );

      await page
        .getByLabel("分支", { exact: true })
        .selectOption(graphUrl.searchParams.get("branch"));
      await page.waitForURL(
        (url) =>
          url.searchParams.get("branch") ===
            graphUrl.searchParams.get("branch") &&
          url.searchParams.get("event") === selectedEventId,
      );
      await expect(detailTitle).toHaveText(selectedEvent.title);

      const copiedUrl = page.url();
      await button(page, "复制图链接").click();
      await expect(
        page.getByText("图链接已复制。", { exact: true }),
      ).toBeVisible();
      await expect
        .poll(() => page.evaluate(() => navigator.clipboard.readText()))
        .toBe(copiedUrl);

      const linkedPage = await context.newPage();
      await linkedPage.goto(copiedUrl, {
        waitUntil: "domcontentloaded",
      });
      await expect(linkedPage.locator("#graph-detail-title")).toHaveText(
        selectedEvent.title,
      );
      await capture(linkedPage, testInfo, "deep-link.png");
      await linkedPage.close();

      await page.reload({ waitUntil: "domcontentloaded" });
      await expect(detailTitle).toHaveText(selectedEvent.title);
      expect(page.url()).toBe(copiedUrl);

      await page.setViewportSize({ width: 390, height: 844 });
      await capture(page, testInfo, "narrow-detail.png");
      await page.keyboard.press("Escape");
      await expect(detailTitle).toBeHidden();
      await expect
        .poll(() =>
          page.evaluate(
            () => document.activeElement?.dataset.eventId ?? null,
          ),
        )
        .toBe(selectedEventId);

      const narrow = await graphGeometry(page, graphData);
      expect(narrow.pageWidth).toBeLessThanOrEqual(390);
      await button(page, "适配全图").click();
      await page.waitForFunction(() => {
        const element = document.querySelector(".graph-viewport");
        return element.scrollWidth - element.clientWidth <= 4;
      });
      const narrowFit = await graphGeometry(page, graphData);
      geometryEvidence = {
        desktopLeft: left.scrollLeft,
        desktopRight: right.scrollLeft,
        narrowWidth: narrow.pageWidth,
        narrowFitScrollRange: narrowFit.scrollRange,
      };
      await capture(page, testInfo, "narrow-fit.png");
      expect(narrowFit.scrollRange).toBeLessThanOrEqual(4);
    });

    await test.step("missing event and service recovery", async () => {
      const branchId = new URL(page.url()).searchParams.get("branch");
      const branch = graphData.branches.find((item) => item.id === branchId);
      expect(branch?.headEventId).toBeTruthy();

      const missingEventUrl = new URL(
        `/books/${encodeURIComponent(graphData.book.id)}`,
        server.origin,
      );
      missingEventUrl.searchParams.set("branch", branchId);
      missingEventUrl.searchParams.set("event", randomUUID());

      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(missingEventUrl.href, {
        waitUntil: "domcontentloaded",
      });
      const missingNotice = page.getByText(
        "链接中的事件不在当前分支中，已定位到当前末尾。",
        { exact: true },
      );
      await expect(missingNotice).toBeVisible();
      await page.waitForURL(
        (url) => url.searchParams.get("event") === branch.headEventId,
      );
      await button(page, "关闭提示").click();
      await expect(missingNotice).toBeHidden();

      const graphUrl = new URL(
        `/books/${encodeURIComponent(graphData.book.id)}/graph`,
        server.origin,
      );
      graphUrl.searchParams.set("branch", branchId);
      graphUrl.searchParams.set("event", branch.headEventId);
      await page.goto(graphUrl.href, { waitUntil: "domcontentloaded" });
      await expect(page.locator("#graph-detail-title")).toBeVisible();

      offlineExpected = true;
      await stopServer();
      await page
        .getByRole("link", { name: "返回正文", exact: true })
        .first()
        .click();
      await expect(
        page.getByRole("heading", { name: "无法打开史书", exact: true }),
      ).toBeVisible();
      await capture(page, testInfo, "offline-reader.png");

      const restarted = await startServer();
      if (restarted.origin === graphUrl.origin) {
        await button(page, "重新读取").click();
      } else {
        const recovered = new URL(
          `/books/${encodeURIComponent(graphData.book.id)}`,
          restarted.origin,
        );
        recovered.searchParams.set("branch", branchId);
        recovered.searchParams.set("event", branch.headEventId);
        await page.goto(recovered.href, { waitUntil: "domcontentloaded" });
      }
      await expect(
        page.getByRole("heading", {
          name: graphData.book.title,
          exact: true,
        }),
      ).toBeVisible();
      offlineExpected = false;
      await capture(page, testInfo, "recovered-reader.png");
    });

    await test.step("a late save keeps the branch selected while the request was pending", async () => {
      await page.goto(resumed.readerUrl);
      const branch = page.getByLabel("分支", { exact: true });
      await expect(branch).toHaveValue(resumed.branchId);
      const title = "导航期间保存的记录";
      await page.getByLabel("事件标题", { exact: true }).fill(title);
      await page.getByLabel("事件正文", { exact: true }).fill("保存完成时，读者已切换到另一条分支。");

      const endpoint = `**/api/books/${resumed.bookId}/branches/${resumed.branchId}/events`;
      let release;
      let intercepted;
      const gate = new Promise((resolve) => { release = resolve; });
      const pending = new Promise((resolve) => { intercepted = resolve; });
      await page.route(endpoint, async (route) => {
        intercepted();
        await gate;
        await route.continue();
      }, { times: 1 });

      try {
        const saved = page.waitForResponse((response) =>
          response.url().endsWith(`/${resumed.branchId}/events`) &&
          response.request().method() === "POST");
        await button(page, "保存事件").click();
        await pending;
        await branch.selectOption(resumed.baselineId);
        await expect(branch).toHaveValue(resumed.baselineId);
        release();
        const response = await saved;
        expect(response.status()).toBe(201);
        expect((await response.json()).event.title).toBe(title);
        await page.evaluate(() => new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve))));
        expect(new URL(page.url()).searchParams.get("branch")).toBe(resumed.baselineId);
        await branch.selectOption(resumed.branchId);
        await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible();
      } finally {
        release();
      }
    });

    await test.step("a graph link with an invalid branch preserves the visible event and reports recovery", async () => {
      const link = new URL(`/books/${resumed.bookId}/graph`, server.origin);
      link.searchParams.set("branch", randomUUID());
      link.searchParams.set("event", resumed.rootId);
      await page.goto(link.href);
      await expect(page.locator("#graph-detail-title")).toHaveText(resumed.rootTitle);
      await expect(page.getByText("链接中的分支不存在，已打开事件所属分支或基线。", { exact: true })).toBeVisible();
      expect(new URL(page.url()).searchParams.get("branch")).toBe(resumed.baselineId);
      expect(new URL(page.url()).searchParams.get("event")).toBe(resumed.rootId);
    });

    await test.step("an earlier refork scopes hypotheses and the graph stores the reading position", async () => {
      const client = await connectMcp(server.endpoint, "refork");
      const hypothesis = "从模块化讨论之前推演另一条工具链路径。";
      let fork;
      let dense;
      try {
        ({ branch: fork } = await callSuccess(client, "fork_branch", {
          bookId: seeded.bookId, parentBranchId: seeded.branchId,
          eventId: seeded.rootId, name: "从更早的前史分叉", hypothesis,
        }));
        const first = await callSuccess(client, "read_context", {
          bookId: seeded.bookId,
          branchId: fork.id,
          expectedRevision: resumed.revision,
          limit: 1,
        });
        expect(first.events.map(({ id }) => id)).toEqual([seeded.rootId]);
        expect(first.lineage.map(({ id }) => id)).toEqual([seeded.baselineId, seeded.branchId, fork.id]);
        expect(first.lineage[1].hypothesis).toBe("");
        expect(first.activeHypotheses.map(({ hypothesis }) => hypothesis)).toEqual([hypothesis]);
        const pinned = await callSuccess(client, "read_context", {
          bookId: seeded.bookId,
          branchId: seeded.branchId,
          expectedRevision: resumed.revision,
          snapshotHeadId: seeded.rootId,
        });
        expect(pinned.activeHypotheses).toEqual([]);
        expect(pinned.branch.hypothesis).toBe("");

        const events = Array.from({ length: 13 }, (_, i) => ({
          key: `stage-${i}`, title: `反事实构建记录 ${i + 1}`,
          body: `维护组记录第 ${i + 1} 阶段的构建结果。`, sources: [],
        }));
        dense = await callSuccess(client, "append_events", {
          bookId: seeded.bookId,
          branchId: fork.id,
          expectedRevision: resumed.revision,
          expectedHeadId: seeded.rootId,
          operationId: randomUUID(), events,
          causality: events.slice(2).map(({ key }) => ({
            source: { key: events[0].key }, targetKey: key,
            explanation: "首轮构建为后续检查提供了输入。",
          })),
        });
        const history = await request.get(`${server.origin}/api/books/${seeded.bookId}/branches/${fork.id}`);
        expect((await history.json()).activeHypotheses).toEqual(first.activeHypotheses);
      } finally {
        await client.close();
      }
      await page.goto(`${server.origin}/books/${seeded.bookId}?branch=${seeded.baselineId}&event=${seeded.baselineOnlyId}`);
      await expect(page.getByLabel("分支", { exact: true })).toHaveValue(seeded.baselineId);
      await page.goto(`${server.origin}/books/${seeded.bookId}/graph?branch=${fork.id}&event=${seeded.rootId}`);
      await expect(page.locator("#graph-detail-title")).toHaveText(seeded.rootTitle);
      await expect(page.getByText(hypothesis, { exact: true }).first()).toBeVisible();
      await expect(page.getByText(/^祖先假设/)).toHaveCount(0);

      const intersections = await causalCardIntersections(page, {
        sourceId: dense.events[0].id,
        targetIds: dense.events.slice(2).map(({ id }) => id),
      });
      expect(intersections).toEqual({ edges: 11, collisions: [] });
      await page.keyboard.press("Escape");
      await expect(page.locator("#graph-detail-title")).toBeHidden();
      await page.getByRole("link", { name: "返回书架", exact: true }).click();
      await page.getByRole("link", { name: `打开《${seeded.bookTitle}》`, exact: true }).click();
      await expect(page.getByLabel("分支", { exact: true })).toHaveValue(fork.id);
      await expect(page.getByRole("link", { name: seeded.rootTitle, exact: true }))
        .toHaveAttribute("aria-current", "location");
      await expect(page.getByText(/^祖先假设/)).toHaveCount(0);
    });

    await test.step("a long causal edge from a shared ancestor clears cards in both lanes", async () => {
      const client = await connectMcp(server.endpoint, "cross-lane");
      let book;
      let root;
      let fork;
      let continuation;
      try {
        ({ book } = await callSuccess(client, "create_book", { title: "两条构建历史" }));
        const stages = (label) => Array.from({ length: 6 }, (_, i) => ({
          key: `stage-${i + 1}`,
          title: `${label}第 ${i + 1} 阶段`,
          body: "维护组记录构建结果。",
          sources: [],
        }));
        const baseline = await callSuccess(client, "append_events", {
          bookId: book.id, branchId: book.baselineBranchId,
          expectedRevision: book.revision,
          expectedHeadId: null, operationId: randomUUID(),
          events: [{ key: "root", title: "首次构建", body: "记录构建基准。", sources: [] }, ...stages("基线")],
        });
        root = baseline.eventIds.root;
        ({ branch: fork } = await callSuccess(client, "fork_branch", {
          bookId: book.id, parentBranchId: book.baselineBranchId,
          eventId: root, name: "更换构建流程", hypothesis: "从同一基准调整后续构建流程。",
        }));
        continuation = await callSuccess(client, "append_events", {
          bookId: book.id,
          branchId: fork.id,
          expectedRevision: book.revision,
          expectedHeadId: root,
          operationId: randomUUID(),
          events: stages("推演"),
          causality: [{
            source: { eventId: root }, targetKey: "stage-6",
            explanation: "用首次构建留下的基准比较最终结果。",
          }],
        });
      } finally {
        await client.close();
      }

      await page.goto(`${server.origin}/books/${book.id}/graph?branch=${fork.id}`);
      const graph = await fetchGraph(request, server.origin, book.id);
      expect(graph.events).toHaveLength(13);
      const intersections = await causalCardIntersections(page, {
        sourceId: root, targetIds: [continuation.headEventId],
      });
      expect(intersections).toEqual({ edges: 1, collisions: [] });
    });

    await test.step("compare shared history and two empty continuations by ID", async () => {
      const client = await connectMcp(server.endpoint, "compare");
      const bookId = seeded.bookId;
      const anchor = seeded.anchorId;
      const url = (left, right) =>
        `${server.origin}/books/${bookId}/compare?anchor=${anchor}&left=${left}&right=${right}`;
      const left = page.locator('[data-side="left"]');
      const right = page.locator('[data-side="right"]');
      try {
        await page.goto(url(seeded.baselineId, seeded.branchId));
        await expect(left).toBeVisible();
        await expect(right).toContainText(seeded.hypothesis);
        const fork = async (name) => (await callSuccess(client, "fork_branch", {
          bookId, parentBranchId: seeded.branchId, eventId: anchor, name, hypothesis: name,
        })).branch;
        const x = await fork("保留旧版构建");
        const y = await fork("替换旧版构建");
        await page.goto(url(x.id, y.id));
        await expect(left).toContainText("尚未续写");
        await expect(right).toContainText("尚未续写");
        const append = async (branchId, body) => callSuccess(client, "append_events", {
          bookId,
          branchId,
          expectedRevision: resumed.revision,
          expectedHeadId: anchor,
          operationId: randomUUID(),
          events: [{ key: "step", title: "核对构建结果", body, sources: [] }],
          causality: [{ source: { eventId: anchor }, targetKey: "step", explanation: body }],
        });
        const first = await append(x.id, "保留旧工具链并复查。");
        await page.reload();
        await expect(left).toContainText(first.events[0].body);
        await expect(right).toContainText("尚未续写");
        const second = await append(y.id, "验证新工具链的输出。");
        await page.reload();
        await expect(right).toContainText(second.events[0].body);
        await expect(left).not.toContainText(second.events[0].body);
        await expect(right).not.toContainText(first.events[0].body);
        const other = await fork("第三条工具链");
        const hidden = await append(other.id, "仅第三条分支可见。");
        const snapshot = await callSuccess(client, "read_context", {
          bookId,
          branchId: x.id,
          expectedRevision: resumed.revision,
          snapshotHeadId: anchor,
        });
        expect(snapshot.book.latestAppend).toBeUndefined();
        expect(JSON.stringify(snapshot)).not.toContain(hidden.events[0].id);
        await page.reload();
        const shared = page.locator(`[data-compare-event="${anchor}"]`);
        await expect(shared).toContainText(second.events[0].body);
        await expect(shared).not.toContainText(hidden.events[0].body);
        const target = shared.locator(`a[href*="${second.events[0].id}"]`);
        await target.click();
        await expect(page.locator(`#event-${second.events[0].id} [aria-current]`)).toBeVisible();
        expect(new URL(page.url()).searchParams.get("branch")).toBe(y.id);
        await page.goto(url(x.id, y.id));
        await expect(right).toContainText(second.events[0].body);
        const newer = await callSuccess(client, "append_events", {
          bookId,
          branchId: y.id,
          expectedRevision: resumed.revision,
          expectedHeadId: second.events[0].id,
          operationId: randomUUID(),
          events: [{ key: "next", title: "异地复核", body: "复核输出。", sources: [] }],
        });
        await right.getByRole("button", { name: "生成交接" }).click();
        const preview = right.locator(".agent-handoff__preview");
        await expect(preview).toContainText("生成时预期末尾：" + newer.events[0].id);
        await expect(preview).toContainText("用户选中事件：" + second.events[0].id);
        const latest = await callSuccess(client, "append_events", {
          bookId,
          branchId: y.id,
          expectedRevision: resumed.revision,
          expectedHeadId: newer.events[0].id,
          operationId: randomUUID(),
          events: [{ key: "latest", title: "再次复核", body: "确认输出。", sources: [] }],
        });
        await right.getByRole("button", { name: "更新预览" }).click();
        await expect(preview).toContainText("生成时预期末尾：" + latest.events[0].id);
        await page.goto(`${server.origin}/books/${bookId}?branch=${y.id}&event=${latest.headEventId}`);
        await expect(page.locator(`#event-${latest.headEventId} [aria-current]`)).toBeVisible();
        const external = await callSuccess(client, "append_events", {
          bookId,
          branchId: y.id,
          expectedRevision: resumed.revision,
          expectedHeadId: latest.headEventId,
          operationId: randomUUID(),
          events: [{ key: "remote", title: "外部追加", body: "同步最新记录。", sources: [] }],
        });
        await button(page, "生成交接").click();
        const handoff = page.locator(".agent-handoff");
        await handoff.getByRole("link", { name: "《外部追加》" }).click();
        await expect(page.locator(`#event-${external.headEventId} [aria-current]`)).toBeVisible();
        expect(new URL(page.url()).searchParams.get("event")).toBe(external.headEventId);
        await expect(page.getByText(/链接中的事件不在当前分支中/)).toHaveCount(0);
        await page.goto(url(x.id, x.id));
        await expect(page.getByRole("alert")).toBeVisible();
      } finally {
        await client.close();
      }
    });

    expect(
      unexpectedBrowserErrors,
      "unexpected browser console or page errors",
    ).toEqual([]);
    await writeFile(testInfo.outputPath("summary.json"), JSON.stringify({
      seeded,
      resumed,
      graph: {
        branches: graphData.branches.length,
        events: graphData.events.length,
        predecessors: graphData.predecessors.length,
        causal: graphData.causality.length,
        spanning: spanningEdges.length,
        geometry: geometryEvidence,
      },
    }, null, 2));
  } finally {
    await stopServer();
  }
});

test("P2 real dual clients reject stale revisions and append after maintenance", async ({
  page,
}, testInfo) => {
  let server;
  let primary;
  let second;

  try {
    server = await startRegyre();
    primary = await connectMcp(server.endpoint, "p2-primary");
    second = await connectMcp(server.endpoint, "p2-second");
    const fixture = await seedP2Book(
      primary,
      `P2 双客户端 ${randomUUID().slice(0, 8)}`,
    );

    const firstPage = await callSuccess(primary, "read_context", {
      bookId: fixture.book.id,
      branchId: fixture.baselineId,
      expectedRevision: fixture.revision,
      snapshotHeadId: fixture.baselineHeadId,
      limit: 1,
    });
    expect(firstPage.revision).toBe(fixture.revision);
    expect(firstPage.nextAfterEventId).toBe(fixture.rootId);

    await page.goto(
      `${server.origin}/books/${fixture.book.id}?branch=${fixture.baselineId}&event=${fixture.rootId}`,
      { waitUntil: "domcontentloaded" },
    );
    const draftTitle = "修订前的本地草稿";
    const draftBody = "客户端仍持有旧版本，提交时必须保留这段草稿。";
    await page.getByLabel("事件标题", { exact: true }).fill(draftTitle);
    await page.getByLabel("事件正文", { exact: true }).fill(draftBody);

    const preview = await callSuccess(second, "update_event", {
      bookId: fixture.book.id,
      branchId: fixture.baselineId,
      eventId: fixture.rootId,
      event: {
        title: fixture.rootTitle,
        body: "第二个客户端确认后的共享正文。",
        displayTime: "2026-12-13",
        sources: [{
          label: "修订来源",
          url: "https://example.test/revised-source",
        }],
      },
      expectedRevision: fixture.revision,
      expectedHeadId: fixture.baselineHeadId,
    });
    expect(preview.confirmationRequired).toBe(true);
    expect(preview.affectedBranches.map(({ name }) => name)).toEqual(
      expect.arrayContaining([fixture.childName]),
    );

    const updated = await callSuccess(second, "update_event", {
      bookId: fixture.book.id,
      branchId: fixture.baselineId,
      eventId: fixture.rootId,
      event: {
        title: fixture.rootTitle,
        body: "第二个客户端确认后的共享正文。",
        displayTime: "2026-12-13",
        sources: [{
          label: "修订来源",
          url: "https://example.test/revised-source",
        }],
      },
      expectedRevision: fixture.revision,
      expectedHeadId: fixture.baselineHeadId,
      confirmedBranchIds: preview.affectedBranches.map(({ id }) => id),
    });
    expect(updated.revision).toBe(fixture.revision + 1);

    const stalePage = await callMCPFailure(primary, "read_context", {
      bookId: fixture.book.id,
      branchId: fixture.baselineId,
      expectedRevision: fixture.revision,
      snapshotHeadId: fixture.baselineHeadId,
      afterEventId: fixture.rootId,
      limit: 1,
    });
    expect(stalePage).toMatchObject({
      code: "conflict",
      currentRevision: fixture.revision + 1,
      currentHeadId: fixture.baselineHeadId,
    });

    const staleSave = page.waitForResponse((response) =>
      response.request().method() === "POST" &&
      response
        .url()
        .endsWith(
          `/api/books/${fixture.book.id}/branches/${fixture.baselineId}/events`,
        ),
    );
    await button(page, "保存事件").click();
    expect((await staleSave).status()).toBe(409);
    const conflictAlert = page.getByRole("alert");
    await expect(conflictAlert).toContainText(/版本|重新读取/);
    await expect(conflictAlert).toContainText(String(fixture.revision + 1));
    await expect(
      page.getByLabel("事件标题", { exact: true }),
    ).toHaveValue(draftTitle);
    await expect(
      page.getByLabel("事件正文", { exact: true }),
    ).toHaveValue(draftBody);
    await capture(page, testInfo, "p2-stale-draft.png");

    await page.getByRole("button", { name: /读取最新/ }).click();
    await expect(conflictAlert).toBeHidden();
    const retriedSave = page.waitForResponse((response) =>
      response.request().method() === "POST" &&
      response
        .url()
        .endsWith(
          `/api/books/${fixture.book.id}/branches/${fixture.baselineId}/events`,
        ),
    );
    await button(page, "保存事件").click();
    expect((await retriedSave).status()).toBe(201);
    await expect(
      page.getByRole("heading", { name: draftTitle, exact: true }),
    ).toBeVisible();

    const appendAfterRevision = await appendP2Events(second, {
      bookId: fixture.book.id,
      branchId: fixture.childId,
      expectedRevision: fixture.revision + 1,
      expectedHeadId: fixture.childHeadId,
      events: [{
        key: "after-revision",
        title: "修订后继续追加",
        body: "历史版本已经大于 1，续写仍应成功。",
        sources: [],
      }],
    });
    expect(appendAfterRevision.eventIds["after-revision"]).toBeTruthy();

    await writeFile(
      testInfo.outputPath("p2-dual-client-summary.json"),
      JSON.stringify({
        staleRevision: fixture.revision,
        currentRevision: updated.revision,
        stalePaginationCode: stalePage.code,
        staleSaveStatus: 409,
        appendAfterRevision: appendAfterRevision.headEventId,
      }, null, 2),
    );
  } finally {
    if (second) {
      await second.close();
    }
    if (primary) {
      await primary.close();
    }
    if (server) {
      await server.stop();
    }
  }
});

test("P2 browser maintenance refreshes graph and comparison and protects children", async ({
  page,
  request,
}, testInfo) => {
  let server;
  let client;

  try {
    server = await startRegyre();
    client = await connectMcp(server.endpoint, "p2-maintenance");
    const fixture = await seedP2Book(
      client,
      `P2 维护 ${randomUUID().slice(0, 8)}`,
    );
    const grandchild = await callSuccess(client, "fork_branch", {
      bookId: fixture.book.id,
      parentBranchId: fixture.childId,
      eventId: fixture.childHeadId,
      name: "待删除叶子",
      hypothesis: "这个叶子分支只用于验证安全删除。",
    });
    await appendP2Events(client, {
      bookId: fixture.book.id,
      branchId: grandchild.branch.id,
      expectedRevision: fixture.revision,
      expectedHeadId: fixture.childHeadId,
      events: [{
        key: "leaf",
        title: "叶子独有事件",
        body: "删除叶子时，这条事件应一并清理。",
        sources: [],
      }],
    });

    const before = await fetchGraph(request, server.origin, fixture.book.id);
    const beforeRoot = before.events.find(
      (event) => event.id === fixture.rootId,
    );
    const beforeEdges = before.causality.filter(
      (edge) =>
        edge.sourceEventId === fixture.rootId ||
        edge.targetEventId === fixture.rootId,
    );
    await page.goto(
      `${server.origin}/books/${fixture.book.id}?branch=${fixture.baselineId}&event=${fixture.rootId}`,
      { waitUntil: "domcontentloaded" },
    );

    const article = page.locator(`#event-${fixture.rootId}`);
    await article
      .getByRole("button", {
        name: `修订《${fixture.rootTitle}》`,
        exact: true,
      })
      .click();
    const editor = page.locator(".event-edit");
    const editorForm = editor.locator("form");
    const revisedBody = "共享修订后的正文，应同步显示在正文、图和比较页。";
    const revisedSource = "共享修订来源";
    await editorForm
      .getByLabel("事件正文", { exact: true })
      .fill(revisedBody);
    await editorForm
      .getByLabel(/^来源(?:名称|说明)$/)
      .first()
      .fill(revisedSource);
    await editorForm
      .getByLabel(/来源链接/)
      .first()
      .fill("https://example.test/shared-revision");
    await editorForm.getByRole("button", { name: "保存修订" }).click();

    let dialog = confirmationDialog(page);
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText(fixture.childName);
    await expect(dialog).toContainText(grandchild.branch.name);
    await editor.getByRole("button", { name: "取消修订" }).click();
    await expect(editor).toBeHidden();
    const afterCancel = await fetchGraph(
      request,
      server.origin,
      fixture.book.id,
    );
    expect(
      afterCancel.events.find(({ id }) => id === fixture.rootId)?.body,
    ).toBe(beforeRoot.body);

    await article
      .getByRole("button", {
        name: `修订《${fixture.rootTitle}》`,
        exact: true,
      })
      .click();
    await editorForm
      .getByLabel("事件正文", { exact: true })
      .fill(revisedBody);
    await editorForm
      .getByLabel(/^来源(?:名称|说明)$/)
      .first()
      .fill(revisedSource);
    await editorForm
      .getByLabel(/来源链接/)
      .first()
      .fill("https://example.test/shared-revision");
    await editorForm.getByRole("button", { name: "保存修订" }).click();
    dialog = confirmationDialog(page);
    await expect(dialog).toBeVisible();
    const lateFork = await callSuccess(client, "fork_branch", {
      bookId: fixture.book.id,
      parentBranchId: fixture.baselineId,
      eventId: fixture.rootId,
      name: "预览后新增分支",
      hypothesis: "旧确认必须包含这条新增影响范围。",
    });

    await dialog
      .getByRole("button", {
        name: /^确认(?:修订（影响 .* 条分支）|影响 .* 条分支并保存)$/,
      })
      .click();
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText(lateFork.branch.name);
    const previewUnchanged = await fetchGraph(
      request,
      server.origin,
      fixture.book.id,
    );
    expect(
      previewUnchanged.events.find(({ id }) => id === fixture.rootId)?.body,
    ).toBe(beforeRoot.body);

    const confirmed = page.waitForResponse((response) =>
      response.request().method() === "PATCH" &&
      response
        .url()
        .endsWith(
          `/api/books/${fixture.book.id}/branches/${fixture.baselineId}/events/${fixture.rootId}`,
        ),
    );
    await dialog
      .getByRole("button", {
        name: /^确认(?:修订（影响 .* 条分支）|影响 .* 条分支并保存)$/,
      })
      .click();
    expect((await confirmed).status()).toBe(200);
    await expect(article).toContainText(revisedBody);
    await expect(article).toContainText(revisedSource);

    const after = await fetchGraph(request, server.origin, fixture.book.id);
    const afterRoot = after.events.find(
      (event) => event.id === fixture.rootId,
    );
    expect(afterRoot).toMatchObject({
      id: beforeRoot.id,
      branchId: beforeRoot.branchId,
      predecessorId: beforeRoot.predecessorId,
      body: revisedBody,
    });
    expect(afterRoot.sources).toContainEqual({
      label: revisedSource,
      url: "https://example.test/shared-revision",
    });
    expect(
      after.causality.filter(
        (edge) =>
          edge.sourceEventId === fixture.rootId ||
          edge.targetEventId === fixture.rootId,
      ),
    ).toEqual(beforeEdges);

    await page.goto(
      `${server.origin}/books/${fixture.book.id}/graph?branch=${fixture.baselineId}&event=${fixture.rootId}`,
      { waitUntil: "domcontentloaded" },
    );
    await expect(page.locator("#graph-detail-title")).toHaveText(
      fixture.rootTitle,
    );
    await expect(page.locator(".graph-detail__event-body")).toHaveText(
      revisedBody,
    );

    await page.goto(
      `${server.origin}/books/${fixture.book.id}/compare?anchor=${fixture.rootId}&left=${fixture.baselineId}&right=${fixture.childId}`,
      { waitUntil: "domcontentloaded" },
    );
    const sharedEvent = page.locator(
      `[data-compare-event="${fixture.rootId}"]`,
    );
    const left = page.locator('[data-side="left"]');
    const right = page.locator('[data-side="right"]');
    await expect(sharedEvent).toHaveCount(1);
    await expect(sharedEvent).toContainText(revisedBody);
    await expect(sharedEvent).toContainText(revisedSource);
    await expect(
      sharedEvent.getByText(revisedSource, { exact: true }),
    ).toBeVisible();
    await expect(left.locator("[data-compare-event]")).toHaveCount(1);
    await expect(right.locator("[data-compare-event]")).toHaveCount(1);
    await expect(left).toContainText("基线在共享起点之后继续。");
    await expect(right).toContainText("旧路径从同一共享起点继续。");
    await expect(left).not.toContainText(revisedBody);
    await expect(right).not.toContainText(revisedBody);
    await capture(page, testInfo, "p2-revised-compare.png");

    await page.goto(
      `${server.origin}/books/${fixture.book.id}?branch=${fixture.baselineId}&event=${fixture.rootId}`,
      { waitUntil: "domcontentloaded" },
    );
    await openMaintenance(page);
    const revisedBookTitle = `P2 维护完成 ${randomUUID().slice(0, 6)}`;
    await page.getByLabel("史书标题", { exact: true }).fill(revisedBookTitle);
    await page
      .getByLabel("史书介绍", { exact: true })
      .fill("浏览器维护表单已完成史书修订。");
    const bookSave = page.waitForResponse((response) =>
      response.request().method() === "PATCH" &&
      new URL(response.url()).pathname === `/api/books/${fixture.book.id}`,
    );
    await button(page, "保存史书").click();
    expect((await bookSave).status()).toBe(200);
    await expect(
      page.getByRole("heading", { name: revisedBookTitle, exact: true }),
    ).toBeVisible();

    await page
      .getByLabel("分支", { exact: true })
      .selectOption(fixture.childId);
    await openMaintenance(page);
    const revisedBranchName = "旧路径修订后";
    await page
      .getByLabel("分支名称", { exact: true })
      .fill(revisedBranchName);
    await page
      .getByLabel("分支假设", { exact: true })
      .fill("浏览器分支维护后继续保留独立假设。");
    const branchSave = page.waitForResponse((response) =>
      response.request().method() === "PATCH" &&
      new URL(response.url()).pathname ===
        `/api/books/${fixture.book.id}/branches/${fixture.childId}`,
    );
    await button(page, "保存分支").click();
    expect((await branchSave).status()).toBe(200);
    await expect(
      page.getByLabel("分支", { exact: true }).locator("option", {
        hasText: revisedBranchName,
      }),
    ).toHaveCount(1);

    const afterMaintenance = await fetchGraph(
      request,
      server.origin,
      fixture.book.id,
    );
    const currentRevision = assertRevision(afterMaintenance.book.revision);
    const appendAfterMaintenance = await appendP2Events(client, {
      bookId: fixture.book.id,
      branchId: fixture.childId,
      expectedRevision: currentRevision,
      expectedHeadId: fixture.childHeadId,
      events: [{
        key: "maintenance-append",
        title: "维护后续写",
        body: "修订后的版本应继续允许追加。",
        sources: [],
      }],
    });
    expect(appendAfterMaintenance.headEventId).toBeTruthy();

    await page.goto(
      `${server.origin}/books/${fixture.book.id}?branch=${fixture.childId}&event=${fixture.childHeadId}`,
      { waitUntil: "domcontentloaded" },
    );
    await openMaintenance(page);
    await button(page, "删除当前分支").click();
    dialog = confirmationDialog(page);
    await expect(dialog).toContainText(/子分支|依赖/);
    const rejectedDelete = page.waitForResponse((response) =>
      response.request().method() === "DELETE" &&
      response
        .url()
        .endsWith(
          `/api/books/${fixture.book.id}/branches/${fixture.childId}`,
        ),
    );
    await dialog.getByRole("button", { name: /确认删除/ }).click();
    expect((await rejectedDelete).status()).toBe(409);
    await expect(page.getByRole("alert")).toContainText(/子分支|依赖/);
    await expect(page.getByRole("alert")).not.toContainText("版本已变化");

    await page.goto(
      `${server.origin}/books/${fixture.book.id}?branch=${grandchild.branch.id}&event=${fixture.childHeadId}`,
      { waitUntil: "domcontentloaded" },
    );
    await openMaintenance(page);
    await button(page, "删除当前分支").click();
    dialog = confirmationDialog(page);
    const deletedLeaf = page.waitForResponse((response) =>
      response.request().method() === "DELETE" &&
      response
        .url()
        .endsWith(
          `/api/books/${fixture.book.id}/branches/${grandchild.branch.id}`,
        ),
    );
    await dialog.getByRole("button", { name: /确认删除/ }).click();
    expect((await deletedLeaf).status()).toBe(200);
    await expect(
      page
        .getByLabel("分支", { exact: true })
        .locator(`option[value="${grandchild.branch.id}"]`),
    ).toHaveCount(0);

    await page.evaluate(({ bookId, branchId, eventId }) => {
      localStorage.setItem(
        `regyre:last-location:${bookId}`,
        JSON.stringify({ branch: branchId, event: eventId }),
      );
    }, {
      bookId: fixture.book.id,
      branchId: fixture.childId,
      eventId: fixture.childHeadId,
    });
    await openMaintenance(page);
    await button(page, "删除史书").click();
    dialog = confirmationDialog(page);
    await expect(dialog).toContainText(revisedBookTitle);
    const deletedBook = page.waitForResponse((response) =>
      response.request().method() === "DELETE" &&
      new URL(response.url()).pathname === `/api/books/${fixture.book.id}`,
    );
    await dialog.getByRole("button", { name: "确认删除史书" }).click();
    expect((await deletedBook).status()).toBe(200);
    await page.waitForURL((url) => url.pathname === "/");
    await expect(
      page.getByRole("heading", { name: "本地书架", exact: true }),
    ).toBeVisible();
    expect(
      await page.evaluate(
        (bookId) => localStorage.getItem(`regyre:last-location:${bookId}`),
        fixture.book.id,
      ),
    ).toBeNull();
    await expect(
      page.getByRole("link", { name: `打开《${revisedBookTitle}》` }),
    ).toHaveCount(0);

    await page.goto(
      `${server.origin}/books/${fixture.book.id}`,
      { waitUntil: "domcontentloaded" },
    );
    await expect(
      page.getByRole("heading", { name: /无法打开史书|页面不存在/ }),
    ).toBeVisible();
    await capture(page, testInfo, "p2-deleted-book.png");
  } finally {
    if (client) {
      await client.close();
    }
    if (server) {
      await server.stop();
    }
  }
});

test("P2 large browser import and export preserve DAG and comparison", async ({
  page,
  request,
}, testInfo) => {
  let server;
  let client;

  try {
    server = await startRegyre();
    client = await connectMcp(server.endpoint, "p2-archive");
    const fixture = await seedP2Book(
      client,
      `P2 归档 ${randomUUID().slice(0, 8)}`,
      { largeBody: true },
    );
    const originalGraph = await fetchGraph(
      request,
      server.origin,
      fixture.book.id,
    );
    const originalSignature = graphSignature(originalGraph);

    await page.goto(
      `${server.origin}/books/${fixture.book.id}?branch=${fixture.baselineId}&event=${fixture.largeEventId}`,
      { waitUntil: "domcontentloaded" },
    );
    await openMaintenance(page);
    const jsonText = await downloadText(page, "导出 JSON");
    expect(Buffer.byteLength(jsonText)).toBeGreaterThan(1 << 20);
    const archive = JSON.parse(jsonText);
    expect(archive.formatVersion).toBe("regyre.book.v1");
    expect(archive.book.id).toBe(fixture.book.id);
    expect(archive.book.visibility).toBe("private");
    expect(archive.branches.length).toBe(originalGraph.branches.length);
    expect(archive.events.length).toBe(originalGraph.events.length);
    expect(archive.causalEdges.length).toBe(originalGraph.causality.length);

    const markdown = await downloadText(page, "导出 Markdown");
    expect(markdown).toContain(fixture.book.title);
    expect(markdown).toContain(fixture.childName);
    expect(markdown).toContain("共享起点直接影响旧路径的后续判断。");
    expect(markdown).toContain("https://example.test/original-source");

    const firstImport = await importArchive(
      page,
      server.origin,
      jsonText,
      "p2-large-book.json",
    );
    expect(firstImport.book.id).not.toBe(fixture.book.id);
    const firstGraph = await fetchGraph(
      request,
      server.origin,
      firstImport.book.id,
    );
    expect(graphSignature(firstGraph)).toEqual(originalSignature);
    const firstBaselineId = firstImport.book.baselineBranchId;
    const firstChild = firstGraph.branches.find(
      (branch) => branch.name === fixture.childName,
    );
    expect(firstChild).toBeTruthy();
    const firstRoot = firstGraph.events.find(
      (event) => event.title === fixture.rootTitle,
    );
    expect(firstRoot).toBeTruthy();

    await page.goto(
      `${server.origin}/books/${firstImport.book.id}/graph?branch=${firstBaselineId}&event=${firstRoot.id}`,
      { waitUntil: "domcontentloaded" },
    );
    await expect(page.locator(".graph-viewport")).toBeVisible();
    const geometry = await graphGeometry(page, firstGraph);
    expect(geometry.nodes).toHaveLength(firstGraph.events.length);
    await capture(page, testInfo, "p2-imported-graph-desktop.png");
    await page.keyboard.press("Escape");
    await expect(page.locator("#graph-detail-title")).toBeHidden();
    await page.setViewportSize({ width: 390, height: 844 });
    await button(page, "适配全图").click();
    await expect.poll(() => page.evaluate(() => {
      const viewport = document.querySelector(".graph-viewport");
      return viewport.scrollWidth - viewport.clientWidth;
    })).toBeLessThanOrEqual(4);
    await capture(page, testInfo, "p2-imported-graph-narrow.png");

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(
      `${server.origin}/books/${firstImport.book.id}/compare?anchor=${firstRoot.id}&left=${firstBaselineId}&right=${firstChild.id}`,
      { waitUntil: "domcontentloaded" },
    );
    await expect(page.locator('[data-side="left"]')).toContainText(
      "基线在共享起点之后继续。",
    );
    await expect(page.locator('[data-side="right"]')).toContainText(
      "旧路径从同一共享起点继续。",
    );
    await expect(page.locator('[data-side="right"]')).toContainText(
      fixture.childName,
    );
    await capture(page, testInfo, "p2-imported-compare.png");

    const secondImport = await importArchive(
      page,
      server.origin,
      jsonText,
      "p2-large-book-copy.json",
    );
    expect(secondImport.book.id).not.toBe(firstImport.book.id);
    expect(secondImport.book.id).not.toBe(fixture.book.id);
    const secondGraph = await fetchGraph(
      request,
      server.origin,
      secondImport.book.id,
    );
    expect(graphSignature(secondGraph)).toEqual(originalSignature);

    await callSuccess(client, "update_book", {
      bookId: firstImport.book.id,
      title: "只修改第一份导入副本",
      description: "第二份副本和原书不得随之变化。",
      expectedRevision: assertRevision(firstImport.book.revision),
    });
    const books = await callSuccess(client, "list_books", {});
    expect(
      books.books.find(({ id }) => id === firstImport.book.id)?.title,
    ).toBe("只修改第一份导入副本");
    expect(
      books.books.find(({ id }) => id === secondImport.book.id)?.title,
    ).toBe(fixture.book.title);
    expect(
      books.books.find(({ id }) => id === fixture.book.id)?.title,
    ).toBe(fixture.book.title);

    await page.goto(server.origin, { waitUntil: "domcontentloaded" });
    await page
      .getByRole("button", { name: /^导入史书(?:（JSON）)?$/ })
      .click();
    await page.getByLabel("史书 JSON 文件", { exact: true }).setInputFiles({
      name: "p2-bad-version.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify({
        ...archive,
        formatVersion: "regyre.book.v0",
      })),
    });
    await button(page, "校验并导入").click();
    await expect(page.getByRole("alert")).toContainText(/版本|formatVersion/);
    expect(new URL(page.url()).pathname).toBe("/");

    await writeFile(
      testInfo.outputPath("p2-import-export-summary.json"),
      JSON.stringify({
        originalBookId: fixture.book.id,
        firstImportBookId: firstImport.book.id,
        secondImportBookId: secondImport.book.id,
        archiveBytes: Buffer.byteLength(jsonText),
        branches: originalGraph.branches.length,
        events: originalGraph.events.length,
        causalEdges: originalGraph.causality.length,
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

test("P5 three-axis appearance, anti-FOUC reload, and graph handoff drawer", async ({
  page,
}) => {
  let server;
  let client;
  const evidence = {};

  try {
    server = await startRegyre();
    client = await connectMcp(server.endpoint, "p5-appearance");
    const fixture = await seedP2Book(
      client,
      `P5 视觉 ${randomUUID().slice(0, 8)}`,
    );

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(
      `${server.origin}/books/${fixture.book.id}/graph?branch=${fixture.baselineId}&event=${fixture.rootId}`,
      { waitUntil: "domcontentloaded" },
    );
    await expect(page.locator(".graph-viewport")).toBeVisible();
    const firstFold = await page.evaluate(() => {
      const graph = document.querySelector(".graph-viewport");
      const firstNode = document.querySelector(".graph-node");
      const graphRect = graph.getBoundingClientRect();
      const nodeRect = firstNode.getBoundingClientRect();
      return {
        graphTop: graphRect.top,
        graphHeight: graphRect.height,
        nodeTop: nodeRect.top,
        nodeBottom: nodeRect.bottom,
        viewportHeight: innerHeight,
      };
    });
    expect(firstFold.graphTop).toBeLessThan(firstFold.viewportHeight);
    expect(firstFold.graphHeight).toBeGreaterThanOrEqual(320);
    expect(firstFold.nodeTop).toBeGreaterThanOrEqual(firstFold.graphTop);
    expect(firstFold.nodeBottom).toBeLessThanOrEqual(
      firstFold.graphTop + firstFold.graphHeight,
    );
    evidence.firstFold = firstFold;

    const zoomOrder = await page
      .locator(".graph-page-zoom__stepper > *")
      .evaluateAll((items) =>
        items.map(
          (item) =>
            item.getAttribute("aria-label") ?? item.textContent.trim(),
        ),
      );
    expect(zoomOrder).toEqual(["缩小", "100%", "放大"]);

    await expect(page.locator(".graph-handoff-drawer")).toHaveCount(0);

    const appearance = button(page, "外观");
    await appearance.focus();
    await page.keyboard.press("Enter");
    await expect(page.locator(".brand-name")).toHaveText("REGYRE");
    await expect(page.locator(".brand-subtitle")).toHaveCount(0);
    await expect(page.locator("html")).toHaveClass(/font-sans/);
    await expect(appearance).toHaveAttribute("aria-expanded", "true");
    await page.getByRole("radio", { name: "午夜星盘", exact: true }).click();
    await expect(page.locator("html")).toHaveClass(/scheme-midnight/);
    await page.getByRole("radio", { name: "档案等宽", exact: true }).click();
    await expect(page.locator("html")).toHaveClass(/font-mono/);
    await page.getByRole("radio", { name: "零动效", exact: true }).click();
    await expect(page.locator("html")).toHaveClass(/motion-none/);
    await page.getByRole("radio", { name: "纯净", exact: true }).click();
    await expect(page.locator("html")).toHaveClass(/surface-clean/);
    expect(
      await page.evaluate(() => ({
        scheme: localStorage.getItem("regyre-scheme"),
        font: localStorage.getItem("regyre-font"),
        surface: localStorage.getItem("regyre-surface"),
        motion: localStorage.getItem("regyre-motion"),
      })),
    ).toEqual({
      scheme: "midnight",
      font: "mono",
      surface: "clean",
      motion: "none",
    });
    await page.getByRole("radio", { name: "典籍宋体", exact: true }).click();
    await expect(page.locator("html")).toHaveClass(/font-serif/);
    await page.getByRole("radio", { name: "制图", exact: true }).click();
    await expect(page.locator("html")).toHaveClass(/surface-drafting/);
    await page.getByRole("radio", { name: "克制", exact: true }).click();
    await page.getByRole("radio", { name: "微光", exact: true }).click();
    await page.getByRole("radio", { name: "流光", exact: true }).click();
    await expect(page.locator("html")).toHaveClass(/surface-halo/);
    await expect(page.locator("html")).toHaveClass(/motion-flow/);
    await page.keyboard.press("Escape");
    await expect(appearance).toHaveAttribute("aria-expanded", "false");
    await expect(appearance).toBeFocused();

    const baselineNode = page.locator(
      `.graph-node[data-event-id="${fixture.baselineHeadId}"]`,
    );
    const childNode = page.locator(
      `.graph-node[data-event-id="${fixture.childHeadId}"]`,
    );
    const rootNode = page.locator(
      `.graph-node[data-event-id="${fixture.rootId}"]`,
    );
    const causalEdge = page.locator(
      `path[data-edge-kind="causal"][data-source-event-id="${fixture.rootId}"][data-target-event-id="${fixture.childHeadId}"]`,
    );

    await baselineNode.click();
    await expect(baselineNode).toHaveClass(/graph-node--selected/);
    await expect(rootNode).not.toHaveClass(/graph-node--dimmed/);
    await expect(childNode).toHaveClass(/graph-node--dimmed/);
    await expect(causalEdge).toHaveClass(/graph-edge--dimmed/);
    await captureP5Evidence(page, "p5-graph-focus-desktop.png");

    await button(page, "交给 Agent 续写").click();
    await expect(page.locator(".graph-handoff-drawer")).toBeVisible();
    await captureP5Evidence(page, "p5-handoff-drawer-desktop.png");
    await button(page, "关闭交接面板").click();
    await expect(page.locator(".graph-handoff-drawer")).toHaveCount(0);

    await childNode.click();
    await expect(childNode).toHaveClass(/graph-node--selected/);
    await expect(causalEdge).toHaveClass(/graph-edge--causal-focused/);
    const flowAnimation = await causalEdge.evaluate((element) => ({
      animationName: getComputedStyle(element).animationName,
      animationDuration: getComputedStyle(element).animationDuration,
    }));
    expect(flowAnimation.animationName).toBe("causal-edge-flow");
    expect(flowAnimation.animationDuration).not.toBe("0s");

    await page.goto(
      `${server.origin}/books/${fixture.book.id}?branch=${fixture.baselineId}&event=${fixture.rootId}`,
      { waitUntil: "domcontentloaded" },
    );
    await page
      .getByLabel("分支", { exact: true })
      .selectOption(fixture.childId);
    await expect(
      page.getByRole("heading", { name: "旧路径后续", exact: true }),
    ).toBeVisible();
    const cascade = await page.locator(".event-item").evaluateAll((items) =>
      items.slice(0, 2).map((item) => ({
        animationName: getComputedStyle(item).animationName,
        animationDelay: getComputedStyle(item).animationDelay,
      })),
    );
    expect(cascade[0]).toEqual({
      animationName: "event-cascade-in",
      animationDelay: "0s",
    });
    expect(cascade[1]).toEqual({
      animationName: "event-cascade-in",
      animationDelay: "0.03s",
    });

    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(
      `${server.origin}/books/${fixture.book.id}/graph?branch=${fixture.childId}&event=${fixture.childHeadId}`,
      { waitUntil: "domcontentloaded" },
    );
    await expect(page.locator(".graph-viewport")).toBeVisible();
    const reducedMotion = await page.evaluate(() => {
      const edge = document.querySelector(
        'path[data-edge-kind="causal"][data-edge-focused="true"]',
      ) ?? document.querySelector('path[data-edge-kind="causal"]');
      return {
        duration: getComputedStyle(document.documentElement)
          .getPropertyValue("--motion-duration")
          .trim(),
        animationName: getComputedStyle(edge).animationName,
        animationDuration: getComputedStyle(edge).animationDuration,
        animationIterationCount: getComputedStyle(edge)
          .animationIterationCount,
      };
    });
    expect(
      Number.parseFloat(reducedMotion.duration) * 1000,
    ).toBeLessThanOrEqual(0.01);
    expect(
      Number.parseFloat(reducedMotion.animationDuration) * 1000,
    ).toBeLessThanOrEqual(0.01);
    expect(reducedMotion.animationIterationCount).toBe("1");
    await page.emulateMedia({ reducedMotion: "no-preference" });

    await button(page, "外观").click();
    await page.getByRole("radio", { name: "午夜星盘", exact: true }).click();
    await page.getByRole("radio", { name: "档案等宽", exact: true }).click();
    await page.getByRole("radio", { name: "微光", exact: true }).click();
    await page.getByRole("radio", { name: "流光", exact: true }).click();
    await page.keyboard.press("Escape");
    expect(
      await page.evaluate(() => ({
        scheme: localStorage.getItem("regyre-scheme"),
        font: localStorage.getItem("regyre-font"),
        surface: localStorage.getItem("regyre-surface"),
        motion: localStorage.getItem("regyre-motion"),
      })),
    ).toEqual({
      scheme: "midnight",
      font: "mono",
      surface: "halo",
      motion: "flow",
    });

    const graphURL = page.url();
    await page.goto(graphURL, { waitUntil: "commit" });
    await page.waitForFunction(() => {
      const root = document.documentElement;
      return (
        document.body &&
        root.classList.contains("scheme-midnight") &&
        getComputedStyle(document.body).backgroundColor !==
          "rgba(0, 0, 0, 0)"
      );
    });
    const earlyPaint = await page.evaluate(() => ({
      classes: [...document.documentElement.classList],
      bodyBackground: getComputedStyle(document.body).backgroundColor,
      themeColor: document
        .querySelector('meta[name="theme-color"]')
        ?.getAttribute("content"),
    }));
    expect(earlyPaint.classes).toEqual(
      expect.arrayContaining([
        "scheme-midnight",
        "font-mono",
        "surface-halo",
        "motion-flow",
      ]),
    );
    expect(earlyPaint.bodyBackground).toBe("rgb(21, 26, 33)");
    expect(earlyPaint.themeColor).toBe("#151a21");
    evidence.earlyPaint = earlyPaint;

    await expect(page.locator(".graph-viewport")).toBeVisible();

    const schemes = [
      { label: "羊皮档案", id: "parchment", themeColor: "#f5f2ec" },
      { label: "午夜星盘", id: "midnight", themeColor: "#151a21" },
      { label: "冷石展厅", id: "slate", themeColor: "#f3f5f8" },
      { label: "宣纸朱批", id: "vermilion", themeColor: "#fafaf7" },
    ];
    evidence.screenshots = {};
    evidence.visuals = {};

    for (const scheme of schemes) {
      await page.setViewportSize({ width: 1440, height: 900 });
      await button(page, "外观").click();
      await page.getByRole("radio", { name: scheme.label }).click();
      await expect(page.locator("html")).toHaveClass(
        new RegExp(`scheme-${scheme.id}`),
      );
      await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute(
        "content",
        scheme.themeColor,
      );
      await page.keyboard.press("Escape");
      expect(
        await page.evaluate(
          (key) => localStorage.getItem(key),
          "regyre-scheme",
        ),
      ).toBe(scheme.id);

      evidence.screenshots[scheme.id] = {};
      evidence.visuals[scheme.id] = {};
      for (const viewport of p5ViewportMatrix) {
        await page.setViewportSize({
          width: viewport.width,
          height: viewport.height,
        });
        await button(page, "适配全图").click();
        const metrics = await p5VisualMetrics(page);
        expect(
          metrics.pageOverflow,
          `${scheme.id} ${viewport.id} horizontal overflow`,
        ).toBeLessThanOrEqual(1);
        expect(metrics.primaryOnPage).toBeGreaterThanOrEqual(4.5);
        expect(metrics.primaryOnSurface).toBeGreaterThanOrEqual(4.5);
        expect(metrics.mutedOnSurface).toBeGreaterThanOrEqual(4.5);
        expect(metrics.accentOnTint).toBeGreaterThanOrEqual(4.5);
        expect(metrics.causalOnPage).toBeGreaterThanOrEqual(3.0);
        expect(metrics.themeColor).toBe(scheme.themeColor);
        if (scheme.id === "midnight") {
          expect(metrics.bodyBackground).toBe("rgb(21, 26, 33)");
          expect(metrics.graphBackground).not.toBe("rgb(255, 255, 255)");
        }

        const filename = `p5-${scheme.id}-${viewport.id}.png`;
        await captureP5Evidence(page, filename);
        evidence.screenshots[scheme.id][viewport.id] = filename;
        evidence.visuals[scheme.id][viewport.id] = metrics;
      }
    }

    await page.setViewportSize({ width: 1440, height: 900 });
    await button(page, "外观").click();
    await page.getByRole("radio", { name: "午夜星盘", exact: true }).click();
    await page.keyboard.press("Escape");
    await page.goto(graphURL, { waitUntil: "domcontentloaded" });
    await expect(page.locator("html")).toHaveClass(/scheme-midnight/);
    await expect(page.locator("html")).toHaveClass(/surface-halo/);
    await expect(page.locator("html")).toHaveClass(/motion-flow/);
    await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute(
      "content",
      "#151a21",
    );

    await mkdir(p5EvidenceDirectory, { recursive: true });
    await writeFile(
      join(p5EvidenceDirectory, "p5-browser-matrix.json"),
      JSON.stringify({
        baseCommit: "379dc63",
        viewportMatrix: p5ViewportMatrix,
        zoomOrder,
        flowAnimation,
        cascade,
        reducedMotion,
        ...evidence,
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

test("P7 open event edit and composer drafts bind snapshot across concurrent updates", async ({
  page,
}) => {
  let server;
  let second;

  try {
    server = await startRegyre();
    second = await connectMcp(server.endpoint, "p7-draft-snapshot");
    const fixture = await seedP2Book(
      second,
      `P7 草稿快照 ${randomUUID().slice(0, 8)}`,
    );

    await page.goto(
      `${server.origin}/books/${fixture.book.id}?branch=${fixture.baselineId}&event=${fixture.rootId}`,
      { waitUntil: "domcontentloaded" },
    );

    // Open event edit form and modify only the title while keeping an open composer draft.
    await button(page, `修订《${fixture.rootTitle}》`).click();
    const editForm = page.locator(".event-edit");
    await editForm.getByLabel("事件标题", { exact: true }).fill("A 仅改标题草稿");

    const composer = page.locator(".composer");
    await composer.getByLabel("事件标题", { exact: true }).fill("A 的并发续写草稿");
    await composer.getByLabel("事件正文", { exact: true }).fill("基于旧末尾编写的正文。");

    const bRevisedBody = "B 客户端并发修订后的共享事件正文。";
    const preview = await callSuccess(second, "update_event", {
      bookId: fixture.book.id,
      branchId: fixture.baselineId,
      eventId: fixture.rootId,
      event: {
        title: fixture.rootTitle,
        body: bRevisedBody,
        displayTime: "2026-12-13",
        sources: [],
      },
      expectedRevision: fixture.revision,
      expectedHeadId: fixture.baselineHeadId,
    });
    const updated = await callSuccess(second, "update_event", {
      bookId: fixture.book.id,
      branchId: fixture.baselineId,
      eventId: fixture.rootId,
      event: {
        title: fixture.rootTitle,
        body: bRevisedBody,
        displayTime: "2026-12-13",
        sources: [],
      },
      expectedRevision: fixture.revision,
      expectedHeadId: fixture.baselineHeadId,
      confirmedBranchIds: preview.affectedBranches.map(({ id }) => id),
    });

    const concurrentHead = await appendP2Events(second, {
      bookId: fixture.book.id,
      branchId: fixture.baselineId,
      expectedRevision: updated.revision,
      expectedHeadId: fixture.baselineHeadId,
      events: [{
        key: "b-head",
        title: "并发末尾事件",
        body: "B 在基线末尾追加的事件。",
        sources: [],
      }],
    });

    // Trigger Agent Handoff refresh and open the new head inside the same reader view.
    await button(page, "生成交接").click();
    const handoffHeadLink = page
      .locator(".agent-handoff__panel")
      .getByRole("link", { name: "《并发末尾事件》", exact: true });
    await expect(handoffHeadLink).toBeVisible();
    await handoffHeadLink.click();

    // Both open forms must detect external changes and refuse silent overwrite.
    const editAlert = editForm.getByRole("alert");
    await expect(editAlert).toContainText(/外部变更/);
    await expect(editAlert).toContainText(bRevisedBody);
    await expect(editForm.getByRole("button", { name: "保存修订", exact: true })).toBeDisabled();

    // Loading latest server content brings B's revised body into the form cleanly.
    await editForm.getByRole("button", { name: "加载最新内容（放弃草稿）", exact: true }).click();
    await expect(editForm.getByLabel("事件正文", { exact: true })).toHaveValue(bRevisedBody);
    await editForm.getByLabel("事件标题", { exact: true }).fill("确认合并后的新标题");
    await editForm.getByRole("button", { name: "保存修订", exact: true }).click();
    await editForm.getByRole("button", { name: /确认修订（影响/ }).click();
    await expect(editForm).toHaveCount(0);

    const afterEditContext = await callSuccess(second, "read_context", {
      bookId: fixture.book.id,
      branchId: fixture.baselineId,
      eventId: fixture.rootId,
    });
    expect(afterEditContext.selectedEvent.title).toBe("确认合并后的新标题");
    expect(afterEditContext.selectedEvent.body).toBe(bRevisedBody);

    // Composer still blocks blind submit until user explicitly confirms the new branch head.
    const composerAlert = composer.getByRole("alert");
    await expect(composerAlert).toContainText(/外部变更/);
    await expect(composerAlert).toContainText(concurrentHead.headEventId);
    await expect(composer.getByRole("button", { name: "保存事件", exact: true })).toBeDisabled();

    await composer.getByRole("button", { name: "确认基于最新分支末尾续写", exact: true }).click();
    await expect(composerAlert).toHaveCount(0);
    const savedOnNewHead = page.waitForResponse((response) =>
      response.request().method() === "POST" &&
      response
        .url()
        .endsWith(
          `/api/books/${fixture.book.id}/branches/${fixture.baselineId}/events`,
        ),
    );
    await composer.getByRole("button", { name: "保存事件", exact: true }).click();
    expect((await savedOnNewHead).status()).toBe(201);
    await expect(
      page.getByRole("heading", { name: "A 的并发续写草稿", exact: true }),
    ).toBeVisible();
  } finally {
    if (second) {
      await second.close();
    }
    if (server) {
      await server.stop();
    }
  }
});

test("P7 stale handoff background reload does not overwrite newly selected branch draft", async ({
  page,
}) => {
  let server;
  let client;

  try {
    server = await startRegyre();
    client = await connectMcp(server.endpoint, "p7-branch-switch-race");
    const fixture = await seedP2Book(
      client,
      `P7 切分支竞态 ${randomUUID().slice(0, 8)}`,
    );

    await page.goto(
      `${server.origin}/books/${fixture.book.id}?branch=${fixture.baselineId}&event=${fixture.baselineHeadId}`,
      { waitUntil: "domcontentloaded" },
    );
    await expect(page.locator(".composer")).toContainText("Baseline");

    await appendP2Events(client, {
      bookId: fixture.book.id,
      branchId: fixture.baselineId,
      expectedRevision: fixture.revision,
      expectedHeadId: fixture.baselineHeadId,
      events: [{
        key: "handoff-tail",
        title: "交接新末尾事件",
        body: "触发交接后异步刷新。",
        sources: [],
      }],
    });

    let releaseStaleReload;
    const staleReloadReleased = new Promise((resolve) => {
      releaseStaleReload = resolve;
    });
    let staleReloadStarted;
    const staleReloadInFlight = new Promise((resolve) => {
      staleReloadStarted = resolve;
    });
    let baselineFetchCount = 0;

    await page.route(
      `**/api/books/${fixture.book.id}/branches/${fixture.baselineId}`,
      async (route) => {
        baselineFetchCount += 1;
        if (baselineFetchCount === 1) {
          await route.continue();
          return;
        }
        staleReloadStarted();
        await staleReloadReleased;
        try {
          await route.continue();
        } catch {
          // Request may already be aborted by AbortController when branch switched.
        }
      },
    );

    await button(page, "生成交接").click();
    const headLink = page
      .locator(".agent-handoff__panel")
      .getByRole("link", { name: "《交接新末尾事件》", exact: true });
    await expect(headLink).toBeVisible();
    await headLink.click();
    await staleReloadInFlight;

    await page.getByLabel("分支", { exact: true }).selectOption(fixture.childId);
    const composer = page.locator(".composer");
    await expect(composer).toContainText(fixture.childName);

    const switchedDraftTitle = "子分支未保存草稿标题";
    const switchedDraftBody = "切换分支后编写的正文不得被旧分支刷新覆盖。";
    await composer.getByLabel("事件标题", { exact: true }).fill(switchedDraftTitle);
    await composer.getByLabel("事件正文", { exact: true }).fill(switchedDraftBody);

    releaseStaleReload();
    await page.waitForTimeout(300);

    expect(new URL(page.url()).searchParams.get("branch")).toBe(fixture.childId);
    await expect(composer).toContainText(fixture.childName);
    await expect(composer.getByLabel("事件标题", { exact: true })).toHaveValue(
      switchedDraftTitle,
    );
    await expect(composer.getByLabel("事件正文", { exact: true })).toHaveValue(
      switchedDraftBody,
    );
  } finally {
    await page.unrouteAll({ behavior: "ignoreErrors" });
    if (client) {
      await client.close();
    }
    if (server) {
      await server.stop();
    }
  }
});

test("P7 same-branch append invalidates in-flight stale handoff background reload", async ({
  page,
}) => {
  let server;
  let client;

  try {
    server = await startRegyre();
    client = await connectMcp(server.endpoint, "p7-same-branch-append-race");
    const fixture = await seedP2Book(
      client,
      `P7 同分支续写竞态 ${randomUUID().slice(0, 8)}`,
    );

    await page.goto(
      `${server.origin}/books/${fixture.book.id}?branch=${fixture.baselineId}&event=${fixture.baselineHeadId}`,
      { waitUntil: "domcontentloaded" },
    );
    await expect(page.locator(".composer")).toContainText("Baseline");

    const handoffAppend = await appendP2Events(client, {
      bookId: fixture.book.id,
      branchId: fixture.baselineId,
      expectedRevision: fixture.revision,
      expectedHeadId: fixture.baselineHeadId,
      events: [{
        key: "handoff-head",
        title: "交接先到末尾事件",
        body: "点击后触发同分支后台刷新。",
        sources: [],
      }],
    });

    let releaseStaleReload;
    const staleReloadGate = new Promise((resolve) => {
      releaseStaleReload = resolve;
    });
    let staleReloadStarted;
    const staleReloadInFlight = new Promise((resolve) => {
      staleReloadStarted = resolve;
    });
    let baselineFetchCount = 0;

    await page.route(
      `**/api/books/${fixture.book.id}/branches/${fixture.baselineId}`,
      async (route) => {
        baselineFetchCount += 1;
        if (baselineFetchCount === 2) {
          staleReloadStarted();
          await staleReloadGate;
          try {
            await route.continue();
          } catch {
            // Request may already be aborted when append invalidates stale reload.
          }
          return;
        }
        await route.continue();
      },
    );

    await button(page, "生成交接").click();
    const headLink = page
      .locator(".agent-handoff__panel")
      .getByRole("link", { name: "《交接先到末尾事件》", exact: true });
    await expect(headLink).toBeVisible();
    await headLink.click();
    await staleReloadInFlight;

    const composer = page.locator(".composer");
    const newEventTitle = "同分支并发追加新事件";
    await composer.getByLabel("事件标题", { exact: true }).fill(newEventTitle);
    await composer.getByLabel("事件正文", { exact: true }).fill("追加成功后不得被早先延迟的交接刷新回滚。");

    const postAppendPromise = page.waitForResponse((response) =>
      response.request().method() === "POST" &&
      response
        .url()
        .endsWith(
          `/api/books/${fixture.book.id}/branches/${fixture.baselineId}/events`,
        ),
    );
    await composer.getByRole("button", { name: "保存事件", exact: true }).click();
    const postAppendResponse = await postAppendPromise;
    expect(postAppendResponse.status()).toBe(201);
    const appendedPayload = await postAppendResponse.json();
    const newHeadId = appendedPayload.headEventId ?? appendedPayload.event?.id;
    expect(newHeadId).toBeTruthy();

    await expect(
      page.getByRole("heading", { name: newEventTitle, exact: true }),
    ).toBeVisible();
    expect(new URL(page.url()).searchParams.get("event")).toBe(newHeadId);

    // Release the earlier handoff reload only after the new append has rendered.
    releaseStaleReload();
    await page.waitForTimeout(300);

    await expect(
      page.getByRole("heading", { name: newEventTitle, exact: true }),
    ).toBeVisible();
    expect(new URL(page.url()).searchParams.get("event")).toBe(newHeadId);
    expect(handoffAppend.headEventId).not.toBe(newHeadId);
  } finally {
    await page.unrouteAll({ behavior: "ignoreErrors" });
    if (client) {
      await client.close();
    }
    if (server) {
      await server.stop();
    }
  }
});
