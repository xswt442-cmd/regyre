import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { resumeMcp, seedMcp } from "./mcp-flow.mjs";
import { startRegyre } from "./server.mjs";

const button = (page, name) =>
  page.getByRole("button", { name, exact: true });

async function capture(page, testInfo, name) {
  const path = testInfo.outputPath(name);
  await page.screenshot({ path });
  return path;
}

async function fetchGraph(request, origin, bookId) {
  const response = await request.get(
    `${origin}/api/books/${encodeURIComponent(bookId)}/graph`,
  );
  expect(response.ok()).toBe(true);
  return response.json();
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

      await page.goto(resumed.readerUrl, {
        waitUntil: "domcontentloaded",
      });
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
