import type { GraphLayoutNode } from "./graphLayout";

export type NavigationDirectionKey =
  | "ArrowRight"
  | "ArrowLeft"
  | "ArrowDown"
  | "ArrowUp";

export function findNextFocusNode(
  nodes: readonly GraphLayoutNode[],
  currentNode: GraphLayoutNode,
  key: NavigationDirectionKey | string,
): GraphLayoutNode | null {
  const originX = currentNode.x + currentNode.width / 2;
  const originY = currentNode.y + currentNode.height / 2;
  const direction =
    key === "ArrowRight"
      ? { x: 1, y: 0 }
      : key === "ArrowLeft"
        ? { x: -1, y: 0 }
        : key === "ArrowDown"
          ? { x: 0, y: 1 }
          : { x: 0, y: -1 };

  const candidates = nodes
    .filter((node) => node.event.id !== currentNode.event.id)
    .map((node) => {
      const deltaX = node.x + node.width / 2 - originX;
      const deltaY = node.y + node.height / 2 - originY;
      const primary = deltaX * direction.x + deltaY * direction.y;
      const secondary =
        Math.abs(deltaX * direction.y) + Math.abs(deltaY * direction.x);

      return {
        node,
        primary,
        secondary,
      };
    })
    .filter((candidate) => candidate.primary > 1)
    .sort(
      (left, right) =>
        left.primary +
          left.secondary * 1.8 -
          (right.primary + right.secondary * 1.8) ||
        left.node.event.id.localeCompare(right.node.event.id),
    );

  return candidates[0]?.node ?? null;
}
