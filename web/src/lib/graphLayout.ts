import type {
  Branch,
  ChronicleEvent,
  GraphData,
} from "./books";

export const GRAPH_NODE_WIDTH = 224;
export const GRAPH_NODE_HEIGHT = 92;
export const GRAPH_LANE_HEIGHT = 140;
export const GRAPH_COLUMN_GAP = 112;
export const GRAPH_LEFT_GUTTER = 168;
export const GRAPH_CANVAS_PADDING = 56;
export const GRAPH_TOP_PADDING = 32;

export interface GraphLayoutOptions {
  nodeWidth: number;
  nodeHeight: number;
  laneHeight: number;
  columnGap: number;
  leftGutter: number;
  canvasPadding: number;
  topPadding: number;
}

export interface GraphLayoutNode {
  event: ChronicleEvent;
  x: number;
  y: number;
  width: number;
  height: number;
  depth: number;
  laneIndex: number;
  branchId: string;
}

export interface GraphLayoutLane {
  branchId: string;
  name: string;
  index: number;
  baseline: boolean;
  headEventId: string | null;
  y: number;
  height: number;
}

export interface GraphLayoutEdge {
  sourceEventId: string;
  targetEventId: string;
  path: string;
}

export interface GraphLayoutCausalEdge extends GraphLayoutEdge {
  explanation: string;
}

export interface GraphLayout {
  nodes: GraphLayoutNode[];
  lanes: GraphLayoutLane[];
  predecessorEdges: GraphLayoutEdge[];
  causalEdges: GraphLayoutCausalEdge[];
  width: number;
  height: number;
  nodeById: ReadonlyMap<string, GraphLayoutNode>;
}

const defaultOptions: GraphLayoutOptions = {
  nodeWidth: GRAPH_NODE_WIDTH,
  nodeHeight: GRAPH_NODE_HEIGHT,
  laneHeight: GRAPH_LANE_HEIGHT,
  columnGap: GRAPH_COLUMN_GAP,
  leftGutter: GRAPH_LEFT_GUTTER,
  canvasPadding: GRAPH_CANVAS_PADDING,
  topPadding: GRAPH_TOP_PADDING,
};

function compareText(left: string, right: string): number {
  return left.localeCompare(right, "zh-CN", {
    numeric: true,
    sensitivity: "base",
  });
}

function calculateDepths(
  events: ChronicleEvent[],
): ReadonlyMap<string, number> {
  const eventById = new Map(events.map((event) => [event.id, event]));
  const depthById = new Map<string, number>();

  if (eventById.size !== events.length) {
    throw new Error("关系图包含重复的事件 ID。");
  }

  function visit(start: ChronicleEvent): void {
    const chain: ChronicleEvent[] = [];
    const visiting = new Set<string>();
    let current: ChronicleEvent | undefined = start;

    while (current && !depthById.has(current.id)) {
      if (visiting.has(current.id)) {
        throw new Error("事件前驱形成环，无法生成关系图。");
      }

      visiting.add(current.id);
      chain.push(current);

      if (!current.predecessorId) {
        break;
      }

      const predecessor = eventById.get(current.predecessorId);

      if (!predecessor) {
        throw new Error(
          `事件 ${current.id} 的前驱 ${current.predecessorId} 不存在。`,
        );
      }

      current = predecessor;
    }

    for (let index = chain.length - 1; index >= 0; index -= 1) {
      const event = chain[index];

      if (!event) {
        continue;
      }

      const predecessorDepth = event.predecessorId
        ? depthById.get(event.predecessorId)
        : undefined;
      depthById.set(
        event.id,
        predecessorDepth === undefined ? 0 : predecessorDepth + 1,
      );
    }
  }

  for (const event of events) {
    visit(event);
  }

  return depthById;
}

function orderBranches(
  branches: Branch[],
  baselineBranchId: string,
  depthById: ReadonlyMap<string, number>,
): Branch[] {
  const branchById = new Map(branches.map((branch) => [branch.id, branch]));

  if (branchById.size !== branches.length) {
    throw new Error("关系图包含重复的分支 ID。");
  }

  const childrenByParent = new Map<string, Branch[]>();

  for (const branch of branches) {
    if (
      branch.forkEventId &&
      !depthById.has(branch.forkEventId)
    ) {
      throw new Error(
        `分支 ${branch.id} 的分叉事件 ${branch.forkEventId} 不存在。`,
      );
    }

    if (
      branch.headEventId &&
      !depthById.has(branch.headEventId)
    ) {
      throw new Error(
        `分支 ${branch.id} 的末尾事件 ${branch.headEventId} 不存在。`,
      );
    }

    if (!branch.parentBranchId) {
      continue;
    }

    if (!branchById.has(branch.parentBranchId)) {
      throw new Error(
        `分支 ${branch.id} 的父分支 ${branch.parentBranchId} 不存在。`,
      );
    }

    const children = childrenByParent.get(branch.parentBranchId) ?? [];
    children.push(branch);
    childrenByParent.set(branch.parentBranchId, children);
  }

  const compareBranches = (left: Branch, right: Branch): number => {
    const leftForkDepth = left.forkEventId
      ? depthById.get(left.forkEventId) ?? Number.MAX_SAFE_INTEGER
      : Number.MAX_SAFE_INTEGER;
    const rightForkDepth = right.forkEventId
      ? depthById.get(right.forkEventId) ?? Number.MAX_SAFE_INTEGER
      : Number.MAX_SAFE_INTEGER;

    if (leftForkDepth !== rightForkDepth) {
      return leftForkDepth - rightForkDepth;
    }

    const nameOrder = compareText(left.name.trim(), right.name.trim());
    return nameOrder || compareText(left.id, right.id);
  };

  for (const children of childrenByParent.values()) {
    children.sort(compareBranches);
  }

  const baseline = branchById.get(baselineBranchId);

  if (!baseline) {
    throw new Error(`基线分支 ${baselineBranchId} 不存在。`);
  }

  const ordered: Branch[] = [];
  const visited = new Set<string>();

  function appendBranch(branch: Branch): void {
    if (visited.has(branch.id)) {
      return;
    }

    visited.add(branch.id);
    ordered.push(branch);

    for (const child of childrenByParent.get(branch.id) ?? []) {
      appendBranch(child);
    }
  }

  if (baseline) {
    appendBranch(baseline);
  }

  const roots = branches
    .filter(
      (branch) =>
        !branch.parentBranchId ||
        !branchById.has(branch.parentBranchId),
    )
    .sort(compareBranches);

  for (const root of roots) {
    appendBranch(root);
  }

  const remaining = branches
    .filter((branch) => !visited.has(branch.id))
    .sort(compareBranches);

  for (const branch of remaining) {
    appendBranch(branch);
  }

  return ordered;
}

function laneName(
  branch: Pick<Branch, "name" | "baseline">,
  index: number,
): string {
  const name = branch.name.trim();

  if (name) {
    return name;
  }

  return branch.baseline ? "基线" : `未命名分支 ${index + 1}`;
}

function edgePath(
  source: GraphLayoutNode,
  target: GraphLayoutNode,
  offset: number,
): string {
  const sourceX = source.x + source.width;
  const sourceY = source.y + source.height / 2;
  const targetX = target.x;
  const targetY = target.y + target.height / 2;
  const bend = Math.max(36, Math.abs(targetX - sourceX) * 0.42);

  return [
    `M ${sourceX.toFixed(2)} ${sourceY.toFixed(2)}`,
    `C ${(sourceX + bend).toFixed(2)} ${(sourceY + offset).toFixed(2)}`,
    `${(targetX - bend).toFixed(2)} ${(targetY + offset).toFixed(2)}`,
    `${targetX.toFixed(2)} ${targetY.toFixed(2)}`,
  ].join(" ");
}

function gutterCausalPath(
  source: GraphLayoutNode,
  target: GraphLayoutNode,
  routeY: number,
  columnGap: number,
): string {
  const sourceX = source.x + source.width;
  const sourceY = source.y + source.height / 2;
  const targetX = target.x;
  const targetY = target.y + target.height / 2;
  const horizontalDistance = Math.max(1, targetX - sourceX);
  const lead = Math.min(64, columnGap, horizontalDistance / 2);

  // A lane change stays in the column gap immediately before the target.
  return [
    `M ${sourceX.toFixed(2)} ${sourceY.toFixed(2)}`,
    `C ${(sourceX + lead * 0.45).toFixed(2)} ${sourceY.toFixed(2)}`,
    `${(sourceX + lead).toFixed(2)} ${routeY.toFixed(2)}`,
    `${(sourceX + lead).toFixed(2)} ${routeY.toFixed(2)}`,
    `L ${(targetX - lead).toFixed(2)} ${routeY.toFixed(2)}`,
    `C ${(targetX - lead * 0.65).toFixed(2)} ${routeY.toFixed(2)}`,
    `${(targetX - lead * 0.2).toFixed(2)} ${targetY.toFixed(2)}`,
    `${targetX.toFixed(2)} ${targetY.toFixed(2)}`,
  ].join(" ");
}

const gutterInset = (track: number) => 5 + Math.floor(track / 2) * 4;

function planCausalTracks(graph: GraphData, depthById: ReadonlyMap<string, number>) {
  const eventById = new Map(graph.events.map((event) => [event.id, event]));
  const spanning = graph.causality.flatMap((edge) => {
    const source = eventById.get(edge.sourceEventId);
    const target = eventById.get(edge.targetEventId);
    const start = depthById.get(edge.sourceEventId);
    const end = depthById.get(edge.targetEventId);
    return source && target &&
      start !== undefined && end !== undefined && end - start > 1
      ? [{ edge, branchId: source.branchId, start, end }]
      : [];
  }).sort((a, b) => a.start - b.start || a.end - b.end);

  const tracks = new Map<GraphData["causality"][number], number>();
  const trackEndsByBranch = new Map<string, number[]>();
  for (const { edge, branchId, start, end } of spanning) {
    const ends = trackEndsByBranch.get(branchId) ?? [];
    const available = ends.findIndex((previousEnd) => previousEnd < start);
    const track = available === -1 ? ends.length : available;
    ends[track] = end;
    trackEndsByBranch.set(branchId, ends);
    tracks.set(edge, track);
  }
  return { tracks, trackEndsByBranch };
}

export function buildGraphLayout(
  graph: GraphData,
  options: Partial<GraphLayoutOptions> = {},
): GraphLayout {
  const settings: GraphLayoutOptions = {
    ...defaultOptions,
    ...options,
  };
  const events = graph.events;
  const depthById = calculateDepths(events);
  const knownBranchIds = new Set(
    graph.branches.map((branch) => branch.id),
  );

  for (const event of events) {
    if (!knownBranchIds.has(event.branchId)) {
      throw new Error(
        `事件 ${event.id} 所属的分支 ${event.branchId} 不存在。`,
      );
    }
  }

  const orderedBranches = orderBranches(
    graph.branches,
    graph.book.baselineBranchId,
    depthById,
  );

  const { tracks, trackEndsByBranch } = planCausalTracks(graph, depthById);
  let laneTop = settings.topPadding;
  const lanes: GraphLayoutLane[] = orderedBranches.map((branch, index) => {
    const trackCount = trackEndsByBranch.get(branch.id)?.length ?? 0;
    const minNodeTopInset = 26;
    const clearance = trackCount
      ? Math.max(minNodeTopInset, gutterInset(trackCount - 1) + 4)
      : minNodeTopInset;
    const height = Math.max(settings.laneHeight, settings.nodeHeight + 2 * clearance);
    const lane = {
      branchId: branch.id,
      name: laneName(branch, index),
      index,
      baseline: branch.baseline,
      headEventId: branch.headEventId,
      y: laneTop,
      height,
    };
    laneTop += height + 12;
    return lane;
  });
  const laneByBranchId = new Map(
    lanes.map((lane) => [lane.branchId, lane]),
  );
  const maxDepth = events.reduce(
    (maximum, event) =>
      Math.max(maximum, depthById.get(event.id) ?? 0),
    0,
  );
  const occupied = new Set<string>();
  const nodes = events.map((event) => {
    const depth = depthById.get(event.id) ?? 0;
    const lane = laneByBranchId.get(event.branchId);

    if (!lane) {
      throw new Error(`事件 ${event.id} 找不到所属分支泳道。`);
    }

    const positionKey = `${lane.index}:${depth}`;

    if (occupied.has(positionKey)) {
      throw new Error("多个事件占据同一分支泳道和历史深度。");
    }

    occupied.add(positionKey);

    return {
      event,
      x:
        settings.leftGutter +
        depth * (settings.nodeWidth + settings.columnGap),
      y:
        lane.y +
        (lane.height - settings.nodeHeight) / 2,
      width: settings.nodeWidth,
      height: settings.nodeHeight,
      depth,
      laneIndex: lane.index,
      branchId: event.branchId,
    };
  });
  const nodeById = new Map(nodes.map((node) => [node.event.id, node]));
  const predecessorPairs = new Set(
    graph.predecessors.map(
      (edge) => `${edge.sourceEventId}\u0000${edge.targetEventId}`,
    ),
  );
  const causalPairs = new Set(
    graph.causality.map(
      (edge) => `${edge.sourceEventId}\u0000${edge.targetEventId}`,
    ),
  );
  const predecessorEdges: GraphLayoutEdge[] = [];
  const predecessorKeys = new Set<string>();

  for (const edge of graph.predecessors) {
    const pairKey = `${edge.sourceEventId}\u0000${edge.targetEventId}`;

    if (predecessorKeys.has(pairKey)) {
      throw new Error(
        `前驱边 ${edge.sourceEventId} → ${edge.targetEventId} 重复。`,
      );
    }

    const source = nodeById.get(edge.sourceEventId);
    const target = nodeById.get(edge.targetEventId);

    if (!source || !target) {
      throw new Error(
        `前驱边 ${edge.sourceEventId} → ${edge.targetEventId} 引用了不存在的事件。`,
      );
    }

    if (target.event.predecessorId !== source.event.id) {
      throw new Error(
        `前驱边 ${edge.sourceEventId} → ${edge.targetEventId} 与目标事件记录的前驱不一致。`,
      );
    }

    predecessorKeys.add(pairKey);
    predecessorEdges.push({
      sourceEventId: edge.sourceEventId,
      targetEventId: edge.targetEventId,
      path: edgePath(
        source,
        target,
        causalPairs.has(pairKey) ? -12 : 0,
      ),
    });
  }

  for (const event of events) {
    if (
      event.predecessorId &&
      !predecessorKeys.has(
        `${event.predecessorId}\u0000${event.id}`,
      )
    ) {
      throw new Error(
        `事件 ${event.id} 缺少前驱边 ${event.predecessorId} → ${event.id}。`,
      );
    }
  }

  const causalEdges: GraphLayoutCausalEdge[] = [];
  const causalKeys = new Set<string>();
  const causalCandidates = [...graph.causality].sort(
    (left, right) => {
      const leftSource = nodeById.get(left.sourceEventId);
      const rightSource = nodeById.get(right.sourceEventId);
      const leftTarget = nodeById.get(left.targetEventId);
      const rightTarget = nodeById.get(right.targetEventId);

      return (
        (leftSource?.laneIndex ?? -1) -
          (rightSource?.laneIndex ?? -1) ||
        (leftSource?.depth ?? -1) - (rightSource?.depth ?? -1) ||
        (leftTarget?.depth ?? -1) - (rightTarget?.depth ?? -1) ||
        left.sourceEventId.localeCompare(right.sourceEventId) ||
        left.targetEventId.localeCompare(right.targetEventId) ||
        left.explanation.localeCompare(right.explanation)
      );
    },
  );

  for (const edge of causalCandidates) {
    const pairKey = `${edge.sourceEventId}\u0000${edge.targetEventId}`;

    if (causalKeys.has(pairKey)) {
      throw new Error(
        `因果边 ${edge.sourceEventId} → ${edge.targetEventId} 重复。`,
      );
    }

    const source = nodeById.get(edge.sourceEventId);
    const target = nodeById.get(edge.targetEventId);

    if (!source || !target) {
      throw new Error(
        `因果边 ${edge.sourceEventId} → ${edge.targetEventId} 引用了不存在的事件。`,
      );
    }

    if (source.event.id === target.event.id) {
      throw new Error(
        `因果边 ${edge.sourceEventId} → ${edge.targetEventId} 形成自环。`,
      );
    }

    causalKeys.add(pairKey);
    const track = tracks.get(edge);
    let path = edgePath(
      source,
      target,
      predecessorPairs.has(pairKey) ? 12 : 0,
    );

    if (track !== undefined) {
      const lane = lanes[source.laneIndex];

      if (!lane) {
        throw new Error(
          `因果边 ${edge.sourceEventId} → ${edge.targetEventId} 找不到所属泳道。`,
        );
      }

      const inset = gutterInset(track);
      const routeY = track % 2 === 0
        ? lane.y + inset
        : lane.y + lane.height - inset;
      path = gutterCausalPath(source, target, routeY, settings.columnGap);
    }

    causalEdges.push({
      sourceEventId: edge.sourceEventId,
      targetEventId: edge.targetEventId,
      explanation: edge.explanation,
      path,
    });
  }

  const graphWidth = Math.max(
    760,
    settings.leftGutter +
      (maxDepth + 1) * settings.nodeWidth +
      maxDepth * settings.columnGap +
      settings.canvasPadding,
  );
  const graphHeight = Math.max(
    480,
    laneTop + settings.topPadding,
  );

  return {
    nodes,
    lanes,
    predecessorEdges,
    causalEdges,
    width: graphWidth,
    height: graphHeight,
    nodeById,
  };
}
