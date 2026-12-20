import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { expect, test } from "./fixtures.mjs";
import {
  appendP2Events,
  assertRevision,
  button,
  callMCPFailure,
  capture,
  confirmationDialog,
  downloadText,
  fetchGraph,
  graphGeometry,
  graphSignature,
  importArchive,
  openMaintenance,
  seedP2Book,
} from "./helpers.mjs";
import { callSuccess, connectMcp } from "./mcp-flow.mjs";
import { startRegyre } from "./server.mjs";

test("P2 real dual clients reject stale revisions and append after maintenance", async ({
  page,
  browserErrors,
}, testInfo) => {
  browserErrors.allowConsoleError(/status of 409/);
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
  browserErrors,
}, testInfo) => {
  let server;
  let client;

  try {
    browserErrors.allowConsoleError(/status of (400|404|409)/);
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
  browserErrors,
}, testInfo) => {
  browserErrors.allowConsoleError(/status of 400/);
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
