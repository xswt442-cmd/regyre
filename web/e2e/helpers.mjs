import { expect } from "@playwright/test";
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { callSuccess } from "./mcp-flow.mjs";

export const button = (page, name) =>
  page.getByRole("button", { name, exact: true });

export const p5ViewportMatrix = [
  { id: "desktop", width: 1440, height: 900 },
  { id: "narrow", width: 390, height: 844 },
];

export async function capture(page, testInfo, name) {
  const path = testInfo.outputPath(name);
  await page.screenshot({ path });
  return path;
}

export async function prepareP5Screenshot(page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(resolve));
    });
  });
}

export async function captureEvidence(page, testInfo, name) {
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
  });
  await prepareP5Screenshot(page);
  await page.screenshot({
    path: testInfo.outputPath(name),
    animations: "disabled",
  });
}

export async function p5VisualMetrics(page) {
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

export async function fetchGraph(request, origin, bookId) {
  const response = await request.get(
    `${origin}/api/books/${encodeURIComponent(bookId)}/graph`,
  );
  expect(response.ok()).toBe(true);
  return response.json();
}

export function eventTitle(graph, eventId) {
  return graph.events.find((event) => event.id === eventId)?.title ?? null;
}

export function branchName(graph, branchId) {
  return graph.branches.find((branch) => branch.id === branchId)?.name ?? null;
}

export function digest(value) {
  return createHash("sha256").update(value).digest("hex");
}

export function graphSignature(graph) {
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

export function assertRevision(value) {
  expect(Number.isSafeInteger(value)).toBe(true);
  expect(value).toBeGreaterThanOrEqual(1);
  return value;
}

export async function appendP2Events(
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

export async function callMCPFailure(client, name, args) {
  const result = await client.callTool({ name, arguments: args });
  expect(result.isError).toBe(true);
  expect(result.structuredContent).toEqual(expect.any(Object));
  return result.structuredContent;
}

export async function seedP2Book(client, title, { largeBody = false } = {}) {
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

export async function downloadText(page, name) {
  const downloadPromise = page.waitForEvent("download");
  await button(page, name).click();
  const download = await downloadPromise;
  const downloadPath = await download.path();
  expect(downloadPath).toBeTruthy();
  return readFile(downloadPath, "utf8");
}

export async function importArchive(page, serverOrigin, archive, filename) {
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

export async function openMaintenance(page) {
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

export function confirmationDialog(page) {
  return page
    .locator(
      ".event-edit__confirmation, .maintenance-danger__confirm",
    )
    .last();
}

export async function causalCardIntersections(page, { sourceId, targetIds }) {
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

export async function graphGeometry(page, expectedGraph) {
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
