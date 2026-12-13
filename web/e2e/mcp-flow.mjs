import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const BOOK_TITLE = "P6 长链路：Go 工具链模块化分叉";
const BRANCH_NAME = "模块化推迟";
const NESTED_BRANCH_NAME = "工作区约束优先";
const HYPOTHESIS =
  "如果 Go 模块在 2019 年公开后，生态长期停留在 GOPATH 工作流，会怎样？";
const REQUIRED_TOOLS = [
  "list_books",
  "create_book",
  "list_branches",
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
];

const SOURCES = {
  go1: source("Go 官方博客：Go version 1 is released", "https://go.dev/blog/go1"),
  modules: source(
    "Go 官方博客：Using Go Modules",
    "https://go.dev/blog/using-go-modules",
  ),
  go116: source("Go 1.16 官方发布说明", "https://go.dev/doc/go1.16"),
  go121: source("Go 1.21 官方发布说明", "https://go.dev/doc/go1.21"),
  go122: source("Go 1.22 官方发布说明", "https://go.dev/doc/go1.22"),
  go123: source("Go 1.23 官方发布说明", "https://go.dev/doc/go1.23"),
  go124: source("Go 1.24 官方发布说明", "https://go.dev/doc/go1.24"),
  modulesRef: source("Go Modules Reference", "https://go.dev/ref/mod"),
  go118: source(
    "Go 1.18 官方发布说明：Workspaces",
    "https://go.dev/doc/go1.18",
  ),
  releaseHistory: source(
    "Go 官方发布历史",
    "https://go.dev/doc/devel/release",
  ),
};

const BASELINE_EVENTS = [
  event(
    "go1",
    "Go 1 发布",
    "Go 项目公布 Go 1，并承诺后续 Go 1.x 版本保持源码兼容。",
    "2012-03-28",
    SOURCES.go1,
  ),
  event(
    "modules-public",
    "Go 模块进入公开工作流",
    "官方博客介绍 go.mod、模块版本选择，以及在现有项目中逐步采用模块。",
    "2019-03",
    SOURCES.modules,
  ),
  event(
    "modules-default",
    "Go 1.16 默认启用模块感知模式",
    "Go 1.16 默认启用模块感知模式，并继续提供 GOPATH 模式作为回退。",
    "2021-02",
    SOURCES.go116,
  ),
  event(
    "go121",
    "Go 1.21 发布",
    "Go 1.21 发布，标准库加入 slices、maps 与 cmp 包，并更新工具链支持。",
    "2023-08",
    SOURCES.go121,
  ),
  event(
    "go122",
    "Go 1.22 发布",
    "Go 1.22 发布，为这条长链保留一个可核对的后续官方版本节点。",
    "2024-02",
    SOURCES.go122,
  ),
];

const BASELINE_ONLY_EVENTS = [
  event(
    "baseline-go123",
    "Go 1.23 发布",
    "Go 1.23 按官方发布节奏交付，这是基线分支独有的事件。",
    "2024-08",
    SOURCES.go123,
  ),
  event(
    "baseline-go124",
    "Go 1.24 发布",
    "Go 1.24 继续沿基线演进，并作为基线独有末尾保留。",
    "2025-02",
    SOURCES.go124,
  ),
];

const ALTERNATE_EVENTS = [
  event(
    "gopath-continues",
    "GOPATH 依赖模式延续",
    "在这条反事实分支中，模块工作流已经公开，但项目仍以 GOPATH 和 vendoring 作为主要依赖管理方式。",
    "2019 年后（推演）",
    SOURCES.modules,
  ),
  event(
    "compatibility-layer",
    "兼容层维持双轨工具链",
    "工具作者为 GOPATH 与模块两种布局维护兼容层，迁移周期因此延长。",
    "2021（推演）",
    SOURCES.modulesRef,
  ),
  event(
    "workspace-converges",
    "工作区约束成为收敛点",
    "社区最终围绕可重复构建的工作区约束形成新的迁移路径。",
    "2022（推演）",
    SOURCES.go118,
  ),
  event(
    "alternate-go122",
    "用 Go 1.22 发布记录复核兼容路径",
    "团队按 Go 1.22 的正式发布内容复核工具链行为，并保留工作区约束。",
    "2024-02（推演）",
    SOURCES.go122,
  ),
  event(
    "alternate-go123",
    "Go 1.23 延续版本节奏",
    "后续版本继续按官方节奏发布，推演线把工作区约束保留为迁移基线。",
    "2024-08（推演）",
    SOURCES.go123,
  ),
];

const NESTED_EVENTS = [
  event(
    "nested-priority",
    "嵌套分叉：工作区约束优先",
    "从工作区收敛节点再次分叉，把工作区约束设为迁移决策的首要条件。",
    "2022（嵌套推演）",
    SOURCES.go118,
  ),
  event(
    "nested-cache",
    "模块缓存进入团队规范",
    "团队把模块缓存与校验规则写入构建规范，减少双轨迁移中的重复工作。",
    "2023（嵌套推演）",
    SOURCES.modulesRef,
  ),
  event(
    "nested-go122",
    "Go 1.22 工具链验证",
    "嵌套分支使用 Go 1.22 的正式发布内容核对工作区与工具链行为。",
    "2024-02（嵌套推演）",
    SOURCES.go122,
  ),
  event(
    "nested-go123",
    "Go 1.23 兼容检查",
    "Go 1.23 发布后，团队按相同工作区约束复查兼容性。",
    "2024-08（嵌套推演）",
    SOURCES.go123,
  ),
  event(
    "nested-go124",
    "Go 1.24 版本节奏复核",
    "Go 1.24 发布后，团队确认版本节奏没有改变工作区约束。",
    "2025-02（嵌套推演）",
    SOURCES.go124,
  ),
  event(
    "nested-conclusion",
    "工作区迁移结论",
    "嵌套分支把工作区约束和逐版本复核记录为后续迁移结论。",
    "2025（嵌套推演）",
    SOURCES.releaseHistory,
  ),
];

const RESUME_EVENTS = [
  event(
    "resume-go124",
    "Go 1.24 发布后复核工作区约束",
    "新的外部会话按 Go 1.24 正式发布内容复核工作区约束，并保留先前假设。",
    "2025-02（推演）",
    SOURCES.go124,
  ),
  event(
    "resume-conclusion",
    "P6 外部会话续写结论",
    "重启后的独立 MCP 会话从已见末尾续写，把工作区约束保留为最终迁移基线。",
    "2025（推演）",
    SOURCES.releaseHistory,
  ),
];

export async function seedMcp(endpoint) {
  const client = await connectMcp(endpoint, "seed");
  try {
    const emptyBooks = await callSuccess(client, "list_books", {});
    assert.deepEqual(emptyBooks.books, [], "seed requires an empty book shelf");

    const created = await callSuccess(client, "create_book", {
      title: BOOK_TITLE,
      description:
        "P6 MCP 长链路：真实 Go 发布来源、嵌套分支、跨分支因果、会话重启与失败恢复。",
    });
    const book = created.book;
    assertRecord(book, "create_book.book");
    assert.equal(book.title, BOOK_TITLE);
    assertString(book.id, "create_book.book.id");
    assertString(
      book.baselineBranchId,
      "create_book.book.baselineBranchId",
    );
    const revision = assertRevision(
      book.revision,
      "create_book.book.revision",
    );
    assertHttpUrl(created.readerUrl, "create_book.readerUrl");

    const baselineAppend = await appendBatch(client, {
      bookId: book.id,
      branchId: book.baselineBranchId,
      expectedRevision: revision,
      expectedHeadId: null,
      events: BASELINE_EVENTS,
      causality: [
        cause({ key: "go1" }, "modules-public", "官方发布链从 Go 1 继续。"),
        cause(
          { key: "modules-public" },
          "modules-default",
          "公开工作流随后进入默认工具链。",
        ),
        cause(
          { key: "modules-default" },
          "go121",
          "模块工作流延续到 Go 1.21。",
        ),
        cause({ key: "go121" }, "go122", "官方版本节奏继续推进。"),
      ],
    });
    assertBatchResult(
      baselineAppend,
      BASELINE_EVENTS,
      null,
      4,
    );

    const baselineIDs = baselineAppend.eventIds;
    const rootId = baselineIDs.go1;
    const anchorId = baselineIDs["modules-public"];
    const baselineSeedHeadId = baselineAppend.headEventId;

    const alternateFork = await callSuccess(client, "fork_branch", {
      bookId: book.id,
      parentBranchId: book.baselineBranchId,
      eventId: anchorId,
      name: BRANCH_NAME,
      hypothesis: HYPOTHESIS,
    });
    const alternateBranch = alternateFork.branch;
    assertRecord(alternateBranch, "fork_branch.branch");
    assert.equal(alternateBranch.name, BRANCH_NAME);
    assert.equal(alternateBranch.hypothesis, HYPOTHESIS);
    assert.equal(alternateBranch.parentBranchId, book.baselineBranchId);
    assert.equal(alternateBranch.forkEventId, anchorId);
    assert.equal(alternateBranch.headEventId, anchorId);
    assertHttpUrl(alternateFork.readerUrl, "fork_branch.readerUrl");

    const baselineOnlyAppend = await appendBatch(client, {
      bookId: book.id,
      branchId: book.baselineBranchId,
      expectedRevision: revision,
      expectedHeadId: baselineSeedHeadId,
      events: BASELINE_ONLY_EVENTS,
      causality: [
        cause(
          { eventId: baselineIDs.go122 },
          "baseline-go123",
          "基线从 Go 1.22 继续到 Go 1.23。",
        ),
        cause(
          { key: "baseline-go123" },
          "baseline-go124",
          "基线继续沿官方版本节奏推进。",
        ),
      ],
    });
    assertBatchResult(
      baselineOnlyAppend,
      BASELINE_ONLY_EVENTS,
      baselineSeedHeadId,
      2,
    );
    const baselineOnlyId = baselineOnlyAppend.eventIds["baseline-go123"];

    const alternateAppend = await appendBatch(client, {
      bookId: book.id,
      branchId: alternateBranch.id,
      expectedRevision: revision,
      expectedHeadId: anchorId,
      events: ALTERNATE_EVENTS,
      causality: [
        cause(
          { eventId: anchorId },
          "gopath-continues",
          "官方记录显示模块工作流在 2019 年公开，反事实从该事件开始偏离。",
        ),
        cause(
          { key: "gopath-continues" },
          "compatibility-layer",
          "GOPATH 继续作为默认实践，使工具作者需要维护双轨兼容。",
        ),
        cause(
          { key: "compatibility-layer" },
          "workspace-converges",
          "双轨迁移成本推动生态围绕工作区约束重新收敛。",
        ),
        cause(
          { key: "workspace-converges" },
          "alternate-go122",
          "工作区约束进入 Go 1.22 发布后的兼容复核。",
        ),
        cause(
          { key: "alternate-go122" },
          "alternate-go123",
          "1.22 的复核结论支持把版本节奏延续到 1.23。",
        ),
        cause(
          { key: "gopath-continues" },
          "workspace-converges",
          "保留 GOPATH 的项目需要共同的工作区迁移约束。",
        ),
        cause(
          { key: "compatibility-layer" },
          "alternate-go123",
          "早期兼容层积累的差异记录为后续复核提供依据。",
        ),
      ],
    });
    assertBatchResult(
      alternateAppend,
      ALTERNATE_EVENTS,
      anchorId,
      7,
    );
    const alternateIDs = alternateAppend.eventIds;
    const nestedForkEventId = alternateIDs["workspace-converges"];

    const nestedFork = await callSuccess(client, "fork_branch", {
      bookId: book.id,
      parentBranchId: alternateBranch.id,
      eventId: nestedForkEventId,
      name: NESTED_BRANCH_NAME,
      hypothesis:
        "如果工作区约束成为迁移的首要条件，团队会怎样继续演进？",
    });
    const nestedBranch = nestedFork.branch;
    assert.equal(nestedBranch.name, NESTED_BRANCH_NAME);
    assert.equal(nestedBranch.parentBranchId, alternateBranch.id);
    assert.equal(nestedBranch.forkEventId, nestedForkEventId);
    assert.equal(nestedBranch.headEventId, nestedForkEventId);

    const nestedAppend = await appendBatch(client, {
      bookId: book.id,
      branchId: nestedBranch.id,
      expectedRevision: revision,
      expectedHeadId: nestedForkEventId,
      events: NESTED_EVENTS,
      causality: [
        cause(
          { eventId: nestedForkEventId },
          "nested-priority",
          "嵌套分支从共享的工作区收敛节点继续。",
        ),
        cause(
          { key: "nested-priority" },
          "nested-cache",
          "工作区优先推动模块缓存进入团队规范。",
        ),
        cause(
          { key: "nested-cache" },
          "nested-go122",
          "团队规范需要按 Go 1.22 正式内容验证。",
        ),
        cause(
          { key: "nested-go122" },
          "nested-go123",
          "版本推进后继续检查兼容性。",
        ),
        cause(
          { key: "nested-go123" },
          "nested-go124",
          "Go 1.24 发布后再次复核工作区约束。",
        ),
        cause(
          { key: "nested-go124" },
          "nested-conclusion",
          "逐版本复核形成嵌套分支结论。",
        ),
      ],
    });
    assertBatchResult(
      nestedAppend,
      NESTED_EVENTS,
      nestedForkEventId,
      6,
    );

    const branches = await listBranches(client, book.id);
    assert.ok(branches.length >= 3, "seed must create at least 3 branches");
    const baseline = requireBranch(branches, book.baselineBranchId);
    const alternate = requireBranch(branches, alternateBranch.id);
    const nested = requireBranch(branches, nestedBranch.id);
    assert.equal(baseline.baseline, true);
    assert.equal(alternate.parentBranchId, baseline.id);
    assert.equal(nested.parentBranchId, alternate.id);

    const baselineContext = await readAllPages(
      client,
      book.id,
      baseline.id,
      baseline.headEventId,
      3,
      revision,
    );
    const alternateContext = await readAllPages(
      client,
      book.id,
      alternate.id,
      alternate.headEventId,
      3,
      revision,
    );
    const nestedContext = await readAllPages(
      client,
      book.id,
      nested.id,
      nested.headEventId,
      3,
      revision,
    );
    const uniqueEvents = unionEventIDs([
      baselineContext.events,
      alternateContext.events,
      nestedContext.events,
    ]);
    assert.ok(
      uniqueEvents.size > 15,
      `expected more than 15 unique events, got ${uniqueEvents.size}`,
    );

    const baselineSourceEvents = baselineContext.events.filter(
      (item) => item.kind === "baseline",
    );
    assert.ok(
      baselineSourceEvents.length >= 3,
      "baseline must contain at least 3 sourced events",
    );
    for (const item of baselineSourceEvents) {
      assert.ok(
        Array.isArray(item.sources) && item.sources.length > 0,
        `${item.title} must have a source`,
      );
      assert.match(item.sources[0].url, /^https:\/\//);
    }
    assert.ok(
      baselineContext.events.some(
        (item) => item.id === baselineOnlyAppend.eventIds["baseline-go123"],
      ),
      "baseline-only event is missing from baseline context",
    );
    assert.ok(
      !alternateContext.events.some(
        (item) => item.id === baselineOnlyAppend.eventIds["baseline-go123"],
      ),
      "baseline-only event must not appear on the alternate branch",
    );

    const allCausality = unionCausality(
      [baselineContext, alternateContext, nestedContext]
        .flatMap(({ pages }) => pages.map(({ causality }) => causality)),
    );
    assert.ok(
      hasCausalEdge(allCausality, anchorId, alternateIDs["gopath-continues"]),
      "missing baseline-to-alternate spanning causal edge",
    );
    assert.ok(
      hasCausalEdge(allCausality, nestedForkEventId, nestedAppend.eventIds["nested-priority"]),
      "missing alternate-to-nested spanning causal edge",
    );
    assert.ok(allCausality.size >= 2);

    return {
      bookTitle: BOOK_TITLE,
      bookId: book.id,
      revision,
      baselineId: baseline.id,
      baselineHeadId: baseline.headEventId,
      branchId: alternate.id,
      branchName: alternate.name,
      anchorId,
      headId: alternate.headEventId,
      headTitle: ALTERNATE_EVENTS.at(-1).title,
      readerUrl: alternateAppend.readerUrl,
      hypothesis: HYPOTHESIS,
      rootId,
      rootTitle: BASELINE_EVENTS[0].title,
      baselineOnlyId,
      nestedBranchId: nested.id,
      nestedBranchName: nested.name,
      nestedForkEventId,
      nestedHeadId: nested.headEventId,
      totalUniqueEvents: uniqueEvents.size,
      causalEdgeCount: allCausality.size,
      branchCount: branches.length,
      evidence: {
        baselineEventIds: baselineContext.events.map((item) => item.id),
        alternateEventIds: alternateContext.events.map((item) => item.id),
        nestedEventIds: nestedContext.events.map((item) => item.id),
        spanningCausalEdges: [
          [anchorId, alternateIDs["gopath-continues"]],
          [nestedForkEventId, nestedAppend.eventIds["nested-priority"]],
        ],
      },
    };
  } finally {
    await client.close();
  }
}

export async function resumeMcp(endpoint, bookTitle) {
  assert.equal(typeof bookTitle, "string");
  assert.notEqual(bookTitle.trim(), "");

  const primary = await connectMcp(endpoint, "resume-primary");
  try {
    const raceClient = await connectMcp(endpoint, "resume-race");
    try {
      const books = await callSuccess(primary, "list_books", {});
      const matches = books.books.filter((item) => item.title === bookTitle);
      assert.equal(
        matches.length,
        1,
        `expected exactly one book titled ${bookTitle}`,
      );
      const book = matches[0];
      assertString(book.id, "list_books.book.id");
      assertString(
        book.baselineBranchId,
        "list_books.book.baselineBranchId",
      );
      const revision = assertRevision(
        book.revision,
        "list_books.book.revision",
      );

      const branchesBefore = await listBranches(primary, book.id);
      const baseline = requireBranch(branchesBefore, book.baselineBranchId);
      const alternate = requireBranchByName(branchesBefore, BRANCH_NAME);
      const nested = requireBranchByName(branchesBefore, NESTED_BRANCH_NAME);
      assert.equal(alternate.hypothesis, HYPOTHESIS);
      assert.equal(alternate.parentBranchId, baseline.id);
      assert.equal(nested.parentBranchId, alternate.id);
      assertString(alternate.forkEventId, "alternate.forkEventId");
      assertString(nested.forkEventId, "nested.forkEventId");
      assertString(alternate.headEventId, "alternate.headEventId");
      assertString(nested.headEventId, "nested.headEventId");
      assertString(baseline.headEventId, "baseline.headEventId");

      const baselineBefore = await readAllPages(
        primary,
        book.id,
        baseline.id,
        baseline.headEventId,
        3,
        revision,
      );
      const baselineOnly = baselineBefore.events.find(
        (item) => item.title === BASELINE_ONLY_EVENTS[0].title,
      );
      assert.ok(baselineOnly, "resume could not rediscover baseline-only event");

      const alternateBefore = await readAllPages(
        primary,
        book.id,
        alternate.id,
        alternate.headEventId,
        3,
        revision,
      );
      assert.ok(
        alternateBefore.pages.length > 1,
        "pinned alternate context must span multiple pages",
      );
      const seenHeadId = alternateBefore.events.at(-1).id;
      assert.equal(seenHeadId, alternate.headEventId);

      const selected = await callSuccess(primary, "read_context", {
        bookId: book.id,
        branchId: alternate.id,
        expectedRevision: revision,
        snapshotHeadId: seenHeadId,
        eventId: seenHeadId,
        limit: 1,
      });
      assertRecord(selected.selectedEvent, "read_context.selectedEvent");
      assert.equal(selected.selectedEvent.id, seenHeadId);
      assertString(selected.selectedEvent.title, "read_context.selectedEvent.title");
      assertString(selected.selectedEvent.body, "read_context.selectedEvent.body");
      assertHttpUrl(selected.readerUrl, "read_context.readerUrl");

      const nestedBefore = await readAllPages(
        primary,
        book.id,
        nested.id,
        nested.headEventId,
        3,
        revision,
      );
      const nestedHeadBefore = nested.headEventId;
      const raceA = raceArgs(
        book.id,
        nested.id,
        nestedHeadBefore,
        revision,
        "A",
      );
      const raceB = raceArgs(
        book.id,
        nested.id,
        nestedHeadBefore,
        revision,
        "B",
      );
      const [raceResultA, raceResultB] = await Promise.all([
        callTool(primary, "append_events", raceA),
        callTool(raceClient, "append_events", raceB),
      ]);

      const raceEntries = [
        { client: primary, args: raceA, result: raceResultA, label: "A" },
        { client: raceClient, args: raceB, result: raceResultB, label: "B" },
      ];
      const winners = raceEntries.filter((entry) => !entry.result.isError);
      const conflicts = raceEntries.filter((entry) => entry.result.isError);
      assert.equal(winners.length, 1, "race must have exactly one winner");
      assert.equal(conflicts.length, 1, "race must have exactly one conflict");

      const winner = winners[0];
      const conflict = conflicts[0];
      const winnerOutput = structuredResult(
        winner.result,
        "race append_events",
      );
      const conflictOutput = structuredResult(
        conflict.result,
        "race append_events",
      );
      assert.equal(conflictOutput.code, "conflict");
      assertString(conflictOutput.error, "race conflict.error");
      assert.equal(conflictOutput.currentHeadId, winnerOutput.headEventId);

      const repeatResult = await callTool(
        winner.client,
        "append_events",
        winner.args,
      );
      assert.notEqual(repeatResult.isError, true);
      const repeatOutput = structuredResult(
        repeatResult,
        "repeat append_events",
      );
      assert.deepEqual(repeatOutput.eventIds, winnerOutput.eventIds);
      assert.equal(repeatOutput.headEventId, winnerOutput.headEventId);

      const nestedAfterRace = await readAllPages(
        primary,
        book.id,
        nested.id,
        winnerOutput.headEventId,
        200,
        revision,
      );
      const nestedIDsAfterRace = new Set(
        nestedAfterRace.events.map((item) => item.id),
      );
      assert.ok(nestedIDsAfterRace.has(winnerOutput.headEventId));
      for (const item of nestedBefore.events) {
        assert.ok(
          nestedIDsAfterRace.has(item.id),
          `race removed existing nested event ${item.id}`,
        );
      }
      const winnerKey = `race-${winner.label.toLowerCase()}`;
      assert.equal(nestedIDsAfterRace.size, nestedBefore.events.length + 1);
      assert.ok(nestedIDsAfterRace.has(winnerOutput.eventIds[winnerKey]));

      const rollbackArgs = {
        bookId: book.id,
        branchId: nested.id,
        operationId: randomUUID(),
        expectedRevision: revision,
        expectedHeadId: winnerOutput.headEventId,
        events: [
          event(
            "rollback-a",
            "回滚校验甲",
            "若批次无效，这条事件不应写入。",
            "2025（失败恢复）",
            SOURCES.releaseHistory,
          ),
          event(
            "rollback-b",
            "回滚校验乙",
            "该事件包含一个不可见的跨分支因果来源。",
            "2025（失败恢复）",
            SOURCES.releaseHistory,
          ),
        ],
        causality: [
          cause(
            { key: "rollback-a" },
            "rollback-b",
            "同批前序边本身合法。",
          ),
          cause(
            { eventId: baselineOnly.id },
            "rollback-b",
            "基线独有事件在嵌套分支不可见。",
          ),
        ],
      };
      const rollbackResult = await callTool(
        primary,
        "append_events",
        rollbackArgs,
      );
      assert.equal(rollbackResult.isError, true);
      const rollbackError = structuredResult(
        rollbackResult,
        "rollback append_events",
      );
      assert.equal(rollbackError.code, "outside_history");
      assertString(rollbackError.error, "rollback error.error");

      const nestedAfterRollback = await readAllPages(
        primary,
        book.id,
        nested.id,
        winnerOutput.headEventId,
        200,
        revision,
      );
      const nestedIDsAfterRollback = nestedAfterRollback.events.map(
        (item) => item.id,
      );
      assert.deepEqual(
        new Set(nestedIDsAfterRollback),
        nestedIDsAfterRace,
        "illegal multi-event append must roll back completely",
      );
      assert.ok(
        !nestedAfterRollback.events.some(
          (item) => item.title === "回滚校验甲" || item.title === "回滚校验乙",
        ),
      );

      const resumedAppend = await appendBatch(primary, {
        bookId: book.id,
        branchId: alternate.id,
        expectedRevision: revision,
        expectedHeadId: seenHeadId,
        events: RESUME_EVENTS,
        causality: [
          cause(
            { eventId: seenHeadId },
            "resume-go124",
            "新的外部会话从已见末尾继续。",
          ),
          cause(
            { key: "resume-go124" },
            "resume-conclusion",
            "版本复核形成重启后的续写结论。",
          ),
        ],
      });
      assertBatchResult(resumedAppend, RESUME_EVENTS, seenHeadId, 2);

      const alternateAfter = await readAllPages(
        primary,
        book.id,
        alternate.id,
        resumedAppend.headEventId,
        3,
        revision,
      );
      const resumedIDs = Object.values(resumedAppend.eventIds);
      for (const eventId of resumedIDs) {
        assert.ok(
          alternateAfter.events.some((item) => item.id === eventId),
          `resumed event ${eventId} is missing from alternate context`,
        );
      }
      assert.equal(alternateAfter.events.at(-1).id, resumedAppend.headEventId);

      const baselineAfter = await readAllPages(
        primary,
        book.id,
        baseline.id,
        baseline.headEventId,
        3,
        revision,
      );
      assert.deepEqual(
        baselineAfter.events.map((item) => item.id),
        baselineBefore.events.map((item) => item.id),
        "baseline event history changed during resume",
      );
      assert.equal(
        baselineAfter.pages.at(-1).branch.headEventId,
        baseline.headEventId,
      );

      const branchesAfter = await listBranches(primary, book.id);
      const baselineFinal = requireBranch(branchesAfter, baseline.id);
      const alternateFinal = requireBranch(branchesAfter, alternate.id);
      const nestedFinal = requireBranch(branchesAfter, nested.id);
      assert.equal(baselineFinal.headEventId, baseline.headEventId);
      assert.equal(alternateFinal.headEventId, resumedAppend.headEventId);
      assert.equal(nestedFinal.headEventId, winnerOutput.headEventId);

      const allAfter = unionEventIDs([
        baselineAfter.events,
        alternateAfter.events,
        nestedAfterRollback.events,
      ]);
      assert.ok(allAfter.size > 15);

      return {
        bookTitle: BOOK_TITLE,
        bookId: book.id,
        revision,
        baselineId: baseline.id,
        baselineHeadId: baseline.headEventId,
        branchId: alternate.id,
        branchName: alternate.name,
        anchorId: alternate.forkEventId,
        headId: resumedAppend.headEventId,
        headTitle: RESUME_EVENTS.at(-1).title,
        readerUrl: resumedAppend.readerUrl,
        hypothesis: HYPOTHESIS,
        rootId: baselineBefore.events[0].id,
        rootTitle: baselineBefore.events[0].title,
        baselineOnlyId: baselineOnly.id,
        nestedBranchId: nested.id,
        nestedBranchName: nested.name,
        nestedForkEventId: nested.forkEventId,
        nestedHeadId: winnerOutput.headEventId,
        preResumeHeadId: seenHeadId,
        totalUniqueEvents: allAfter.size,
        branchCount: branchesAfter.length,
        evidence: {
          pagination: {
            limit: 3,
            pageEventIDs: alternateBefore.pages.map((page) =>
              page.events.map((item) => item.id),
            ),
            selectedEventId: selected.selectedEvent.id,
          },
          race: {
            winner: winner.label,
            winnerEventId: winnerOutput.headEventId,
            conflictCode: conflictOutput.code,
            conflictCurrentHeadId: conflictOutput.currentHeadId,
          },
          repeat: {
            headEventId: repeatOutput.headEventId,
            eventIds: repeatOutput.eventIds,
          },
          rollback: {
            code: rollbackError.code,
            headEventId: winnerOutput.headEventId,
            eventCount: nestedAfterRollback.events.length,
          },
          baselineUnchanged: true,
          resumedEventIds: resumedAppend.eventIds,
        },
      };
    } finally {
      await raceClient.close();
    }
  } finally {
    await primary.close();
  }
}

export async function connectMcp(endpoint, suffix) {
  assertHttpUrl(endpoint, "MCP endpoint");
  const client = new Client(
    {
      name: `regyre-p2-${suffix}`,
      version: "1.0.0",
    },
    { capabilities: {} },
  );
  const transport = new StreamableHTTPClientTransport(new URL(endpoint));
  await client.connect(transport);
  await discoverTools(client);
  return client;
}

async function discoverTools(client) {
  const tools = new Map();
  let cursor;
  do {
    const result = await client.listTools(cursor ? { cursor } : undefined);
    for (const tool of result.tools) {
      assertRecord(tool.inputSchema, `${tool.name}.inputSchema`);
      tools.set(tool.name, tool);
    }
    cursor = result.nextCursor;
  } while (cursor);

  for (const name of REQUIRED_TOOLS) {
    assert.ok(tools.has(name), `required MCP tool ${name} is missing`);
  }
  return [...tools.keys()];
}

export async function callSuccess(client, name, args) {
  const result = await callTool(client, name, args);
  assert.notEqual(result.isError, true, `${name} returned IsError`);
  return structuredResult(result, name);
}

async function callTool(client, name, args) {
  return client.callTool({
    name,
    arguments: args,
  });
}

function structuredResult(result, label) {
  assertRecord(result.structuredContent, `${label}.structuredContent`);
  return result.structuredContent;
}

async function listBranches(client, bookId) {
  const output = await callSuccess(client, "list_branches", { bookId });
  assert.ok(Array.isArray(output.branches));
  for (const branch of output.branches) {
    assertRecord(branch, "list_branches.branch");
    assertString(branch.id, "branch.id");
    assertString(branch.name, "branch.name");
    assert.equal(typeof branch.baseline, "boolean");
  }
  return output.branches;
}

async function appendBatch(
  client,
  {
    bookId,
    branchId,
    expectedRevision,
    expectedHeadId,
    events,
    causality,
    operationId = randomUUID(),
  },
) {
  return callSuccess(client, "append_events", {
    bookId,
    branchId,
    expectedRevision,
    operationId,
    expectedHeadId,
    events,
    causality,
  });
}

function assertBatchResult(result, events, expectedHeadId, causalCount) {
  assertRecord(result, "append_events");
  assert.ok(Array.isArray(result.events));
  assertRecord(result.eventIds, "append_events.eventIds");
  assertRecord(result.eventUrls, "append_events.eventUrls");
  assert.equal(result.events.length, events.length);
  assert.equal(Object.keys(result.eventIds).length, events.length);
  assert.equal(result.causality.length, causalCount);
  assertHttpUrl(result.readerUrl, "append_events.readerUrl");

  let predecessorId = expectedHeadId;
  for (let index = 0; index < events.length; index += 1) {
    const input = events[index];
    const output = result.events[index];
    assertRecord(output, `append_events.events[${index}]`);
    assert.equal(result.eventIds[input.key], output.id);
    assert.equal(output.predecessorId, predecessorId);
    assert.equal(output.title, input.title);
    assert.equal(output.body, input.body);
    assert.ok(Array.isArray(output.sources));
    assert.ok(output.sources.length > 0);
    assertHttpUrl(
      result.eventUrls[output.id],
      `append_events.eventUrls[${output.id}]`,
    );
    predecessorId = output.id;
  }
  assert.equal(result.headEventId, predecessorId);
}

async function readAllPages(
  client,
  bookId,
  branchId,
  headId,
  limit,
  expectedRevision,
) {
  assertString(headId, "read_context.headId");
  assertRevision(expectedRevision, "read_context.expectedRevision");
  const pages = [];
  const events = [];
  const seen = new Set();
  let afterEventId;

  for (let pageIndex = 0; pageIndex < 100; pageIndex += 1) {
    const args = {
      bookId,
      branchId,
      expectedRevision,
      snapshotHeadId: headId,
      limit,
    };
    if (afterEventId) {
      args.afterEventId = afterEventId;
    }
    const page = await callSuccess(client, "read_context", args);
    assertRecord(page.branch, "read_context.branch");
    assert.equal(page.revision, expectedRevision);
    assert.equal(page.snapshotHeadId, headId);
    assert.equal(page.branch.id, branchId);
    assert.ok(Array.isArray(page.events));
    assert.ok(Array.isArray(page.causality));
    assert.ok(page.events.length > 0);
    assertHttpUrl(page.readerUrl, "read_context.readerUrl");

    for (const item of page.events) {
      assertRecord(item, "read_context.event");
      assertString(item.id, "read_context.event.id");
      assert.ok(!seen.has(item.id), `pagination repeated event ${item.id}`);
      seen.add(item.id);
      events.push(item);
    }
    pages.push(page);

    if (!page.nextAfterEventId) {
      break;
    }
    assert.equal(
      page.nextAfterEventId,
      page.events.at(-1).id,
      "nextAfterEventId must name the final event on the page",
    );
    afterEventId = page.nextAfterEventId;
  }

  assert.ok(pages.length < 100, "pagination exceeded 100 pages");
  assert.equal(events.at(-1).id, headId);
  return { pages, events };
}

function requireBranch(branches, branchId) {
  const matches = branches.filter((item) => item.id === branchId);
  assert.equal(matches.length, 1, `expected one branch ${branchId}`);
  return matches[0];
}

function requireBranchByName(branches, name) {
  const matches = branches.filter((item) => item.name === name);
  assert.equal(matches.length, 1, `expected one branch named ${name}`);
  return matches[0];
}

function unionEventIDs(eventLists) {
  const ids = new Set();
  for (const events of eventLists) {
    for (const item of events) {
      ids.add(item.id);
    }
  }
  return ids;
}

function unionCausality(edgeLists) {
  const edges = new Set();
  for (const list of edgeLists) {
    for (const edge of list) {
      edges.add(
        `${edge.sourceEventId}\u0000${edge.targetEventId}\u0000${edge.explanation}`,
      );
    }
  }
  return edges;
}

function hasCausalEdge(edges, sourceEventId, targetEventId) {
  for (const identity of edges) {
    const [source, target] = identity.split("\u0000");
    if (source === sourceEventId && target === targetEventId) {
      return true;
    }
  }
  return false;
}

function raceArgs(
  bookId,
  branchId,
  expectedHeadId,
  expectedRevision,
  label,
) {
  const key = `race-${label.toLowerCase()}`;
  return {
    bookId,
    branchId,
    expectedRevision,
    operationId: randomUUID(),
    expectedHeadId,
    events: [
      event(
        key,
        `独立会话竞态 ${label}`,
        `独立 MCP 会话 ${label} 从同一已见末尾提交。`,
        "2025（竞态）",
        SOURCES.releaseHistory,
      ),
    ],
    causality: [
      cause(
        { eventId: expectedHeadId },
        key,
        `竞态会话 ${label} 从共享末尾继续。`,
      ),
    ],
  };
}

function event(key, title, body, displayTime, itemSource) {
  return {
    key,
    title,
    body,
    displayTime,
    sources: [itemSource],
  };
}

function source(label, url) {
  return { label, url };
}

function cause(sourceRef, targetKey, explanation) {
  return {
    source: sourceRef,
    targetKey,
    explanation,
  };
}

function assertRecord(value, label) {
  assert.ok(
    typeof value === "object" && value !== null && !Array.isArray(value),
    `${label} must be an object`,
  );
}

function assertString(value, label) {
  assert.equal(typeof value, "string", `${label} must be a string`);
  assert.notEqual(value.trim(), "", `${label} must not be blank`);
}

function assertRevision(value, label) {
  assert.ok(
    Number.isSafeInteger(value) && value >= 1,
    `${label} must be a positive integer`,
  );
  return value;
}

function assertHttpUrl(value, label) {
  assertString(value, label);
  const parsed = new URL(value);
  assert.ok(
    parsed.protocol === "http:" || parsed.protocol === "https:",
    `${label} must use http or https`,
  );
}
