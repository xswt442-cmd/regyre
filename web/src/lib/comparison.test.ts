import { describe, expect, it } from "vitest";
import type { Branch, ChronicleEvent, GraphData } from "./books";
import { compareBranches, comparisonCandidates, comparisonPair } from "./comparison";

function sampleGraph(): GraphData {
  const branches: Branch[] = [
    {
      id: "base",
      bookId: "book-1",
      name: "Baseline",
      headEventId: "b2",
      baseline: true,
      parentBranchId: null,
      forkEventId: null,
      hypothesis: "",
    },
    {
      id: "alt",
      bookId: "book-1",
      name: "Alt",
      headEventId: "a2",
      baseline: false,
      parentBranchId: "base",
      forkEventId: "e1",
      hypothesis: "Alt hypothesis",
    },
    {
      id: "other",
      bookId: "book-1",
      name: "Other",
      headEventId: "o1",
      baseline: false,
      parentBranchId: "base",
      forkEventId: "b2",
      hypothesis: "Later fork",
    },
  ];
  const events: ChronicleEvent[] = [
    {
      id: "e1",
      branchId: "base",
      predecessorId: null,
      title: "Anchor",
      body: "shared",
      sources: [],
      kind: "baseline",
    },
    {
      id: "b2",
      branchId: "base",
      predecessorId: "e1",
      title: "Base 2",
      body: "b2",
      sources: [],
      kind: "baseline",
    },
    {
      id: "a2",
      branchId: "alt",
      predecessorId: "e1",
      title: "Alt 2",
      body: "a2",
      sources: [],
      kind: "speculation",
    },
    {
      id: "o1",
      branchId: "other",
      predecessorId: "b2",
      title: "Other 1",
      body: "o1",
      sources: [],
      kind: "speculation",
    },
  ];
  return {
    book: {
      id: "book-1",
      title: "Compare Book",
      description: "",
      visibility: "private",
      updatedAt: "2026-12-20T00:00:00Z",
      revision: 1,
      changeVersion: 1,
      baselineBranchId: "base",
    },
    branches,
    events,
    predecessors: [],
    causality: [
      { sourceEventId: "e1", targetEventId: "a2", explanation: "visible on alt" },
      { sourceEventId: "b2", targetEventId: "o1", explanation: "hidden from e1 pair" },
    ],
  };
}

describe("comparison helpers", () => {
  it("finds candidates and default comparison pair for an anchor", () => {
    const graph = sampleGraph();
    expect(comparisonCandidates(graph, "e1").map((b) => b.id)).toEqual(["base", "alt"]);
    expect(comparisonPair(graph.branches, "e1", "base")).toEqual(["base", "alt"]);
    expect(comparisonPair(graph.branches, "e1", "alt")).toEqual(["base", "alt"]);
    expect(comparisonPair(graph.branches, "missing", "base")).toBeNull();
  });

  it("splits shared history through the anchor and filters visible causality", () => {
    const graph = sampleGraph();
    const result = compareBranches(graph, "e1", "base", "alt");
    expect(result.shared.map((e) => e.id)).toEqual(["e1"]);
    expect(result.left.events.map((e) => e.id)).toEqual(["b2"]);
    expect(result.right.events.map((e) => e.id)).toEqual(["a2"]);
    expect(result.right.hypotheses.map((b) => b.id)).toEqual(["alt"]);
    expect(result.graph.causality).toHaveLength(1);
    expect(result.graph.causality[0]?.targetEventId).toBe("a2");
  });

  it("rejects identical branches and missing anchors", () => {
    const graph = sampleGraph();
    expect(() => compareBranches(graph, "e1", "base", "base")).toThrow();
    expect(() => compareBranches(graph, "", "base", "alt")).toThrow();
    expect(() => compareBranches(graph, "e1", "base", "other")).toThrow();
  });
});
