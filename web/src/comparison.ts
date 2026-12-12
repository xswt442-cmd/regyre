import type { Branch, ChronicleEvent, GraphData } from "./books";

export interface ComparisonSide {
  branch: Branch;
  events: ChronicleEvent[];
  hypotheses: Branch[];
}

function candidateIds(branches: Branch[], anchorId: string) {
  const ids = new Set<string>();
  for (const branch of branches) {
    if (branch.forkEventId === anchorId && branch.parentBranchId) {
      ids.add(branch.parentBranchId);
      ids.add(branch.id);
    }
  }
  return ids;
}

export function comparisonCandidates(graph: GraphData, anchorId: string): Branch[] {
  const ids = candidateIds(graph.branches, anchorId);
  return graph.branches.filter((branch) => ids.has(branch.id));
}

export function comparisonPair(
  branches: Branch[], anchorId: string, activeBranchId: string,
): [string, string] | null {
  const child = branches.find((branch) =>
    branch.forkEventId === anchorId && branch.parentBranchId === activeBranchId);
  if (child) return [activeBranchId, child.id];
  const active = branches.find((branch) => branch.id === activeBranchId);
  if (active?.forkEventId === anchorId && active.parentBranchId) {
    return [active.parentBranchId, active.id];
  }
  const other = branches.find((branch) => branch.forkEventId === anchorId);
  return other?.parentBranchId ? [other.parentBranchId, other.id] : null;
}

export function compareBranches(graph: GraphData, anchorId: string, leftId: string, rightId: string) {
  if (!anchorId || !leftId || !rightId || leftId === rightId) {
    throw new Error("请选择起点和两条不同的分支。");
  }
  const candidates = comparisonCandidates(graph, anchorId);
  const branches = new Map(graph.branches.map((branch) => [branch.id, branch]));
  const events = new Map(graph.events.map((event) => [event.id, event]));

  function side(id: string): ComparisonSide {
    const branch = candidates.find((candidate) => candidate.id === id);
    if (!branch || branch.bookId !== graph.book.id) {
      throw new Error("这条分支不属于所选史书或分叉点。");
    }
    const visible = new Set<string>();
    const history: ChronicleEvent[] = [];
    let cursor = branch.headEventId;
    while (cursor) {
      const event = events.get(cursor);
      if (!event || visible.has(cursor)) throw new Error("无法读取完整的事件前史。");
      visible.add(cursor);
      history.push(event);
      cursor = event.predecessorId;
    }
    if (!visible.has(anchorId)) throw new Error("分支历史中没有该起点。");
    const hypotheses: Branch[] = [];
    let ancestor: Branch | undefined = branch;
    while (ancestor) {
      if (ancestor.forkEventId && visible.has(ancestor.forkEventId)) hypotheses.push(ancestor);
      ancestor = ancestor.parentBranchId ? branches.get(ancestor.parentBranchId) : undefined;
    }
    return { branch, events: history.reverse(), hypotheses: hypotheses.reverse() };
  }

  const left = side(leftId);
  const right = side(rightId);
  let common = 0;
  while (common < left.events.length && left.events[common]?.id === right.events[common]?.id) {
    common++;
  }
  if (left.events[common - 1]?.id !== anchorId) {
    throw new Error("两条分支并未从所选事件分开，请重新选择起点。");
  }
  const histories = [left, right].map(({ branch, events }) => ({
    branchId: branch.id,
    ids: new Set(events.map(event => event.id)),
  }));
  const causality = graph.causality.flatMap(edge => {
    const history = histories.find(({ ids }) =>
      ids.has(edge.sourceEventId) && ids.has(edge.targetEventId));
    return history ? [{ ...edge, branchId: history.branchId }] : [];
  });
  const shared = left.events.splice(0, common);
  right.events.splice(0, common);
  return { shared, left, right, graph: { ...graph, causality } };
}
