import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { expect, test } from "./fixtures.mjs";
import {
  appendP2Events,
  button,
  captureEvidence,
  p5ViewportMatrix,
  p5VisualMetrics,
  seedP2Book,
} from "./helpers.mjs";
import { callSuccess, connectMcp } from "./mcp-flow.mjs";
import { startRegyre } from "./server.mjs";

test("P5 three-axis appearance, anti-FOUC reload, and graph handoff drawer", async ({
  page,
}, testInfo) => {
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
    await captureEvidence(page, testInfo, "p5-graph-focus-desktop.png");

    await button(page, "交给 Agent 续写").click();
    await expect(page.locator(".graph-handoff-drawer")).toBeVisible();
    await captureEvidence(page, testInfo, "p5-handoff-drawer-desktop.png");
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
      const edge = document.querySelector('path[data-edge-kind="causal"]');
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
        await captureEvidence(page, testInfo, filename);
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

    await writeFile(
      testInfo.outputPath("p5-browser-matrix.json"),
      JSON.stringify({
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
    await page.waitForLoadState("networkidle").catch(() => {});
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));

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
    await page.waitForLoadState("networkidle").catch(() => {});
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));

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
