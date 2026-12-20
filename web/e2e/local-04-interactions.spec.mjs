import { randomUUID } from "node:crypto";
import { expect, test } from "./fixtures.mjs";
import { appendP2Events, button, fetchGraph } from "./helpers.mjs";
import { callSuccess, connectMcp } from "./mcp-flow.mjs";
import { startRegyre } from "./server.mjs";

test("CreateBookForm validates and creates a new book in the browser", async ({
  page,
}) => {
  let server;
  try {
    server = await startRegyre();
    await page.goto(server.origin, { waitUntil: "domcontentloaded" });

    await button(page, "新建史书").click();
    const form = page.locator("form[name='create-book']");
    await expect(form).toBeVisible();

    await button(page, "创建史书").click();
    await expect(form.locator(".field-error")).toContainText("请填写");

    const title = `浏览器新建史书 ${randomUUID().slice(0, 8)}`;
    const description = "通过 CreateBookForm 创建并验证跳转。";
    await form.getByLabel("史书标题", { exact: true }).fill(title);
    await form.getByLabel("史书介绍", { exact: true }).fill(description);
    await button(page, "创建史书").click();

    await expect(page).toHaveURL(/\/books\/[0-9a-f-]+/i);
    await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible();
    await expect(page.locator(".composer")).toContainText("Baseline");
  } finally {
    if (server) {
      await server.stop();
    }
  }
});

test("ForkForm validates and creates a branch from an event in the browser", async ({
  page,
}) => {
  let server;
  let client;
  try {
    server = await startRegyre();
    client = await connectMcp(server.endpoint, "e2e-fork-form");
    const created = await callSuccess(client, "create_book", {
      title: `分叉表单测试 ${randomUUID().slice(0, 8)}`,
      description: "验证 ForkForm",
    });
    const book = created.book;
    const appended = await appendP2Events(client, {
      bookId: book.id,
      branchId: book.baselineBranchId,
      expectedRevision: book.revision,
      expectedHeadId: null,
      events: [
        {
          key: "root",
          title: "初始分叉事件",
          body: "将从此事件创建新分支。",
          sources: [],
        },
      ],
    });
    const rootId = appended.eventIds.root;

    await page.goto(
      `${server.origin}/books/${book.id}?branch=${book.baselineBranchId}&event=${rootId}`,
      { waitUntil: "domcontentloaded" },
    );
    await page
      .getByRole("button", { name: "从《初始分叉事件》分叉", exact: true })
      .click();

    const forkForm = page.locator(".fork-form");
    await expect(forkForm).toBeVisible();
    await forkForm.getByRole("button", { name: "创建分支", exact: true }).click();
    await expect(forkForm).toContainText("请填写分支名称。");
    await expect(forkForm).toContainText("请填写改变的条件。");

    const branchName = "浏览器推演分支";
    const hypothesis = "如果从初始事件改走另一条路，观察后续差异。";
    await forkForm.getByLabel("分支名称", { exact: true }).fill(branchName);
    await forkForm.getByLabel("分叉假设", { exact: true }).fill(hypothesis);
    await forkForm.getByRole("button", { name: "创建分支", exact: true }).click();

    await expect(forkForm).toHaveCount(0);
    await expect(page.locator(".composer")).toContainText(branchName);
    await expect(page.locator("body")).toContainText(hypothesis);
    await expect(page.getByRole("heading", { name: "初始分叉事件", exact: true })).toBeVisible();
  } finally {
    if (client) {
      await client.close();
    }
    if (server) {
      await server.stop();
    }
  }
});

test("EventComposer supports batch events and clears invalid causal source on target change", async ({
  page,
  request,
}) => {
  let server;
  let client;
  try {
    server = await startRegyre();
    client = await connectMcp(server.endpoint, "e2e-composer-batch");
    const created = await callSuccess(client, "create_book", {
      title: `批量与因果测试 ${randomUUID().slice(0, 8)}`,
      description: "验证 EventComposer 批量添加与因果清理",
    });
    const book = created.book;

    await page.goto(`${server.origin}/books/${book.id}`, {
      waitUntil: "domcontentloaded",
    });
    const composer = page.locator(".composer");
    await expect(composer).toBeVisible();

    await composer.getByRole("button", { name: "添加同批事件", exact: true }).click();

    const eventSections = composer.locator(".batch-event");
    await expect(eventSections).toHaveCount(2);

    await eventSections.nth(0).getByLabel("事件标题", { exact: true }).fill("批内第一事件");
    await eventSections.nth(0).getByLabel("事件正文", { exact: true }).fill("第一事件正文。");
    await eventSections.nth(1).getByLabel("事件 2标题", { exact: true }).fill("批内第二事件");
    await eventSections.nth(1).getByLabel("事件 2正文", { exact: true }).fill("第二事件正文。");

    await composer.getByRole("button", { name: "添加因果边", exact: true }).click();
    const targetSelect = composer.getByLabel("因果目标 1", { exact: true });
    const sourceSelect = composer.getByLabel("因果来源 1", { exact: true });

    const targetOptions = await targetSelect.locator("option").evaluateAll((options) =>
      options.map((opt) => ({ value: opt.value, text: opt.textContent ?? "" })),
    );
    const firstKey = targetOptions.find((o) => o.text.includes("批内第一事件"))?.value;
    const secondKey = targetOptions.find((o) => o.text.includes("批内第二事件"))?.value;
    expect(firstKey).toBeTruthy();
    expect(secondKey).toBeTruthy();

    await targetSelect.selectOption(secondKey);
    await sourceSelect.selectOption(`key:${firstKey}`);
    expect(await sourceSelect.inputValue()).toBe(`key:${firstKey}`);

    // Changing target to Event 1 invalidates Event 1 as source -> must clear sourceRef.
    await targetSelect.selectOption(firstKey);
    await expect(sourceSelect).toHaveValue("");

    // Switch target back to Event 2, select Event 1 as source, add explanation, and submit.
    await targetSelect.selectOption(secondKey);
    await sourceSelect.selectOption(`key:${firstKey}`);
    await composer
      .getByLabel("因果说明 1", { exact: true })
      .fill("第一事件直接推动第二事件发生。");

    await composer.getByRole("button", { name: "保存批次", exact: true }).click();
    await expect(page.getByRole("heading", { name: "批内第一事件", exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: "批内第二事件", exact: true })).toBeVisible();

    const graph = await fetchGraph(request, server.origin, book.id);
    expect(graph.events).toHaveLength(2);
    expect(graph.causality).toHaveLength(1);
    expect(graph.causality[0].explanation).toBe("第一事件直接推动第二事件发生。");
  } finally {
    if (client) {
      await client.close();
    }
    if (server) {
      await server.stop();
    }
  }
});

test("ComparePage switches branch dropdowns and narrow-screen side tabs", async ({
  page,
}) => {
  let server;
  let client;
  try {
    server = await startRegyre();
    client = await connectMcp(server.endpoint, "e2e-compare-ui");
    const created = await callSuccess(client, "create_book", {
      title: `比较页交互测试 ${randomUUID().slice(0, 8)}`,
      description: "验证下拉切换与窄屏 Tab",
    });
    const book = created.book;
    const rootRes = await appendP2Events(client, {
      bookId: book.id,
      branchId: book.baselineBranchId,
      expectedRevision: book.revision,
      expectedHeadId: null,
      events: [{ key: "r", title: "共同起点", body: "共享前史。", sources: [] }],
    });
    const anchorId = rootRes.eventIds.r;
    const forkA = await callSuccess(client, "fork_branch", {
      bookId: book.id,
      parentBranchId: book.baselineBranchId,
      eventId: anchorId,
      name: "分支甲",
      hypothesis: "甲假设",
    });
    const forkB = await callSuccess(client, "fork_branch", {
      bookId: book.id,
      parentBranchId: book.baselineBranchId,
      eventId: anchorId,
      name: "分支乙",
      hypothesis: "乙假设",
    });
    await appendP2Events(client, {
      bookId: book.id,
      branchId: book.baselineBranchId,
      expectedRevision: book.revision,
      expectedHeadId: anchorId,
      events: [{ key: "b1", title: "基线后续事件", body: "基线正文", sources: [] }],
    });
    await appendP2Events(client, {
      bookId: book.id,
      branchId: forkA.branch.id,
      expectedRevision: book.revision,
      expectedHeadId: anchorId,
      events: [{ key: "a1", title: "甲后续事件", body: "甲正文", sources: [] }],
    });
    await appendP2Events(client, {
      bookId: book.id,
      branchId: forkB.branch.id,
      expectedRevision: book.revision,
      expectedHeadId: anchorId,
      events: [{ key: "c1", title: "乙后续事件", body: "乙正文", sources: [] }],
    });

    await page.goto(
      `${server.origin}/books/${book.id}/compare?anchor=${anchorId}&left=${book.baselineBranchId}&right=${forkA.branch.id}`,
      { waitUntil: "domcontentloaded" },
    );
    await expect(page.getByText("基线后续事件")).toBeVisible();
    await expect(page.getByText("甲后续事件")).toBeVisible();

    const rightSelect = page.locator("#compare-side-right select");
    const leftSelect = page.locator("#compare-side-left select");
    await rightSelect.selectOption(forkB.branch.id);
    await expect(page).toHaveURL(new RegExp(`right=${forkB.branch.id}`));
    await expect(page.getByText("乙后续事件")).toBeVisible();

    await leftSelect.selectOption(forkA.branch.id);
    await expect(page).toHaveURL(new RegExp(`left=${forkA.branch.id}`));
    await expect(page.getByText("甲后续事件")).toBeVisible();

    // Narrow-screen tab toggle.
    await page.setViewportSize({ width: 390, height: 844 });
    const tabs = page.locator(".compare-side-tabs");
    await expect(tabs).toBeVisible();
    const leftTab = tabs.getByRole("button", { name: /左侧/ });
    const rightTab = tabs.getByRole("button", { name: /右侧/ });

    await expect(leftTab).toHaveAttribute("aria-pressed", "true");
    await expect(rightTab).toHaveAttribute("aria-pressed", "false");

    await rightTab.click();
    await expect(rightTab).toHaveAttribute("aria-pressed", "true");
    await expect(leftTab).toHaveAttribute("aria-pressed", "false");
    await expect(page.locator("#compare-side-right")).toHaveAttribute(
      "data-active",
      "true",
    );
    await expect(page.locator("#compare-side-right")).toBeVisible();

    await leftTab.click();
    await expect(leftTab).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("#compare-side-left")).toHaveAttribute(
      "data-active",
      "true",
    );
    await expect(page.locator("#compare-side-left")).toBeVisible();
  } finally {
    if (client) {
      await client.close();
    }
    if (server) {
      await server.stop();
    }
  }
});

test("GraphCanvas supports keyboard arrow navigation and background drag pan", async ({
  page,
}) => {
  let server;
  let client;
  try {
    server = await startRegyre();
    client = await connectMcp(server.endpoint, "e2e-graph-nav");
    const created = await callSuccess(client, "create_book", {
      title: `图谱导航测试 ${randomUUID().slice(0, 8)}`,
      description: "验证键盘方向键与拖拽平移",
    });
    const book = created.book;
    const batch = [];
    for (let i = 1; i <= 6; i += 1) {
      batch.push({
        key: `e${i}`,
        title: `节点 ${i}`,
        body: `节点正文 ${i}`,
        sources: [],
      });
    }
    const appended = await appendP2Events(client, {
      bookId: book.id,
      branchId: book.baselineBranchId,
      expectedRevision: book.revision,
      expectedHeadId: null,
      events: batch,
    });
    const childFork = await callSuccess(client, "fork_branch", {
      bookId: book.id,
      parentBranchId: book.baselineBranchId,
      eventId: appended.eventIds.e1,
      name: "导航子分支",
      hypothesis: "测试 Down/Up 方向键",
    });
    const childAppended = await appendP2Events(client, {
      bookId: book.id,
      branchId: childFork.branch.id,
      expectedRevision: book.revision,
      expectedHeadId: appended.eventIds.e1,
      events: [
        {
          key: "c1",
          title: "子分支节点 1",
          body: "子分支正文 1",
          sources: [],
        },
      ],
    });
    const childEventId = childAppended.eventIds.c1;

    await page.goto(`${server.origin}/books/${book.id}/graph`, {
      waitUntil: "domcontentloaded",
    });
    const viewport = page.locator(".graph-viewport");
    await expect(viewport).toBeVisible();

    const firstId = appended.eventIds.e1;
    const firstNode = page.locator(`button[data-event-id="${firstId}"]`);
    await firstNode.focus();
    await expect(firstNode).toBeFocused();

    await page.keyboard.press("ArrowRight");
    await expect
      .poll(() =>
        page.evaluate(
          () => document.activeElement?.getAttribute("data-event-id") ?? null,
        ),
      )
      .not.toBe(firstId);
    const movedId = await page.evaluate(
      () => document.activeElement?.getAttribute("data-event-id") ?? null,
    );
    expect(movedId).toBeTruthy();

    await page.keyboard.press("ArrowLeft");
    await expect
      .poll(() =>
        page.evaluate(
          () => document.activeElement?.getAttribute("data-event-id") ?? null,
        ),
      )
      .toBe(firstId);

    // Cross-lane Down/Up navigation to the child branch node and back.
    await page.keyboard.press("ArrowDown");
    await expect
      .poll(() =>
        page.evaluate(
          () => document.activeElement?.getAttribute("data-event-id") ?? null,
        ),
      )
      .toBe(childEventId);

    await page.keyboard.press("ArrowUp");
    await expect
      .poll(() =>
        page.evaluate(
          () => document.activeElement?.getAttribute("data-event-id") ?? null,
        ),
      )
      .toBe(appended.eventIds.e2);

    // Zoom in so viewport overflows horizontally, then drag background.
    const zoomIn = page.getByRole("button", { name: "放大", exact: true });
    for (let i = 0; i < 4; i += 1) {
      if (await zoomIn.isEnabled()) {
        await zoomIn.click();
      }
    }

    const overflow = await viewport.evaluate((el) => ({
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
      scrollLeft: el.scrollLeft,
    }));
    expect(overflow.scrollWidth).toBeGreaterThan(overflow.clientWidth);

    await viewport.evaluate((el) => {
      el.scrollLeft = 0;
      el.scrollTop = 0;
    });
    await viewport.scrollIntoViewIfNeeded();
    const box = await viewport.boundingBox();
    expect(box).not.toBeNull();
    const vpSize = page.viewportSize();
    const startX = Math.min(box.x + box.width * 0.6, vpSize.width - 40);
    const startY = Math.max(box.y + 24, 24);
    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(startX - 180, startY, { steps: 6 });
    await page.mouse.up();

    await expect
      .poll(() => viewport.evaluate((el) => el.scrollLeft))
      .toBeGreaterThan(0);
  } finally {
    if (client) {
      await client.close();
    }
    if (server) {
      await server.stop();
    }
  }
});
