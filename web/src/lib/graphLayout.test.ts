import { describe, expect, it } from "vitest";
import type { Branch, ChronicleEvent, GraphData } from "./books";
import { buildGraphLayout } from "./graphLayout";

function makeGraph(
  branches: Branch[],
  events: ChronicleEvent[],
  causality: GraphData["causality"] = [],
): GraphData {
  return {
    book: {
      id: "book-1",
      title: "Test Book",
      description: "",
      visibility: "private",
      updatedAt: "2026-12-20T00:00:00Z",
      revision: 1,
      changeVersion: 1,
      baselineBranchId:
        branches.find((branch) => branch.baseline)?.id ??
        branches[0]?.id ??
        "base",
    },
    branches,
    events,
    predecessors: events
      .filter((event) => event.predecessorId)
      .map((event) => ({
        sourceEventId: event.predecessorId as string,
        targetEventId: event.id,
      })),
    causality,
  };
}

describe("buildGraphLayout", () => {
  it("returns an empty node layout with one baseline lane for an empty graph", () => {
    const emptyBase: Branch = {
      id: "base",
      bookId: "book-1",
      name: "Baseline",
      headEventId: null,
      baseline: true,
      parentBranchId: null,
      forkEventId: null,
      hypothesis: "",
    };
    const layout = buildGraphLayout(makeGraph([emptyBase], []));
    expect(layout?.nodes).toEqual([]);
    expect(layout?.lanes).toHaveLength(1);
    expect(layout?.lanes[0]?.baseline).toBe(true);
  });

  it("orders baseline first and computes depths across forks", () => {
    const branches: Branch[] = [
      {
        id: "child-b",
        bookId: "book-1",
        name: "Child B",
        headEventId: "e3",
        baseline: false,
        parentBranchId: "base",
        forkEventId: "e1",
        hypothesis: "h-b",
      },
      {
        id: "base",
        bookId: "book-1",
        name: "Baseline",
        headEventId: "e2",
        baseline: true,
        parentBranchId: null,
        forkEventId: null,
        hypothesis: "",
      },
      {
        id: "grandchild",
        bookId: "book-1",
        name: "Grandchild",
        headEventId: "e4",
        baseline: false,
        parentBranchId: "child-b",
        forkEventId: "e3",
        hypothesis: "h-gc",
      },
    ];
    const events: ChronicleEvent[] = [
      {
        id: "e1",
        branchId: "base",
        predecessorId: null,
        title: "Root",
        body: "b",
        sources: [],
        kind: "baseline",
      },
      {
        id: "e2",
        branchId: "base",
        predecessorId: "e1",
        title: "Base 2",
        body: "b",
        sources: [],
        kind: "baseline",
      },
      {
        id: "e3",
        branchId: "child-b",
        predecessorId: "e1",
        title: "Child 1",
        body: "b",
        sources: [],
        kind: "speculation",
      },
      {
        id: "e4",
        branchId: "grandchild",
        predecessorId: "e3",
        title: "Grand 1",
        body: "b",
        sources: [],
        kind: "speculation",
      },
    ];

    const layout = buildGraphLayout(
      makeGraph(branches, events, [
        {
          sourceEventId: "e1",
          targetEventId: "e4",
          explanation: "Root influences grandchild",
        },
      ]),
    );
    expect(layout).not.toBeNull();
    expect(layout?.lanes.map((lane) => lane.branchId)).toEqual([
      "base",
      "child-b",
      "grandchild",
    ]);
    expect(layout?.nodeById.get("e1")?.depth).toBe(0);
    expect(layout?.nodeById.get("e2")?.depth).toBe(1);
    expect(layout?.nodeById.get("e3")?.depth).toBe(1);
    expect(layout?.nodeById.get("e4")?.depth).toBe(2);
    expect(layout?.causalEdges).toHaveLength(1);
    expect(layout?.causalEdges[0]?.path).toMatch(/^M /);
    expect(layout?.predecessorEdges.length).toBeGreaterThanOrEqual(3);
  });

  it("terminates safely when event predecessors or branch parents contain cycles", () => {
    const branches: Branch[] = [
      {
        id: "b1",
        bookId: "book-1",
        name: "B1",
        headEventId: "e1",
        baseline: false,
        parentBranchId: "b2",
        forkEventId: "e2",
        hypothesis: "h1",
      },
      {
        id: "b2",
        bookId: "book-1",
        name: "B2",
        headEventId: "e2",
        baseline: false,
        parentBranchId: "b1",
        forkEventId: "e1",
        hypothesis: "h2",
      },
    ];
    const events: ChronicleEvent[] = [
      {
        id: "e1",
        branchId: "b1",
        predecessorId: "e2",
        title: "E1",
        body: "b",
        sources: [],
        kind: "baseline",
      },
      {
        id: "e2",
        branchId: "b2",
        predecessorId: "e1",
        title: "E2",
        body: "b",
        sources: [],
        kind: "speculation",
      },
    ];

    expect(() => buildGraphLayout(makeGraph(branches, events))).toThrow(/环/);
  });

  it("handles branch parent cycles without hanging", () => {
    const branches: Branch[] = [
      {
        id: "base",
        bookId: "book-1",
        name: "Base",
        headEventId: "e1",
        baseline: true,
        parentBranchId: "b2",
        forkEventId: null,
        hypothesis: "",
      },
      {
        id: "b2",
        bookId: "book-1",
        name: "B2",
        headEventId: "e2",
        baseline: false,
        parentBranchId: "base",
        forkEventId: "e1",
        hypothesis: "h2",
      },
    ];
    const events: ChronicleEvent[] = [
      {
        id: "e1",
        branchId: "base",
        predecessorId: null,
        title: "E1",
        body: "b",
        sources: [],
        kind: "baseline",
      },
      {
        id: "e2",
        branchId: "b2",
        predecessorId: "e1",
        title: "E2",
        body: "b",
        sources: [],
        kind: "speculation",
      },
    ];
    const layout = buildGraphLayout(makeGraph(branches, events));
    expect(layout).not.toBeNull();
    expect(layout?.nodes).toHaveLength(2);
    expect(layout?.lanes).toHaveLength(2);
  });

  it("routes multiple cross-lane causal edges on distinct vertical tracks", () => {
    const branches: Branch[] = [
      {
        id: "base",
        bookId: "book-1",
        name: "Base",
        headEventId: "e2",
        baseline: true,
        parentBranchId: null,
        forkEventId: null,
        hypothesis: "",
      },
      {
        id: "child",
        bookId: "book-1",
        name: "Child",
        headEventId: "e4",
        baseline: false,
        parentBranchId: "base",
        forkEventId: "e1",
        hypothesis: "h1",
      },
    ];
    const events: ChronicleEvent[] = [
      {
        id: "e1",
        branchId: "base",
        predecessorId: null,
        title: "E1",
        body: "b",
        sources: [],
        kind: "baseline",
      },
      {
        id: "e2",
        branchId: "base",
        predecessorId: "e1",
        title: "E2",
        body: "b",
        sources: [],
        kind: "baseline",
      },
      {
        id: "e3",
        branchId: "child",
        predecessorId: "e1",
        title: "E3",
        body: "b",
        sources: [],
        kind: "speculation",
      },
      {
        id: "e4",
        branchId: "child",
        predecessorId: "e3",
        title: "E4",
        body: "b",
        sources: [],
        kind: "speculation",
      },
    ];
    const layout = buildGraphLayout(
      makeGraph(branches, events, [
        {
          sourceEventId: "e1",
          targetEventId: "e3",
          explanation: "First cross-lane edge",
        },
        {
          sourceEventId: "e1",
          targetEventId: "e4",
          explanation: "Second cross-lane edge",
        },
      ]),
    );
    expect(layout?.causalEdges).toHaveLength(2);
    const paths = layout?.causalEdges.map((edge) => edge.path) ?? [];
    expect(new Set(paths).size).toBe(2);
    for (const edge of layout?.causalEdges ?? []) {
      expect(edge.path).toMatch(/^M /);
    }
  });
});
