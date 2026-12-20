import { describe, expect, it } from "vitest";
import type { GraphLayoutNode } from "./graphLayout";
import { findNextFocusNode } from "./graphNavigation";

function makeNode(
  id: string,
  x: number,
  y: number,
  width = 160,
  height = 64,
): GraphLayoutNode {
  return {
    event: {
      id,
      branchId: "base",
      predecessorId: null,
      title: id,
      body: "",
      sources: [],
      kind: "baseline",
    },
    x,
    y,
    width,
    height,
    depth: 0,
    laneIndex: 0,
    branchId: "base",
  };
}

describe("findNextFocusNode", () => {
  it("picks nearest directional node across horizontal and vertical axes", () => {
    const a = makeNode("a", 0, 0);
    const b = makeNode("b", 260, 0);
    const c = makeNode("c", 520, 0);
    const d = makeNode("d", 0, 160);
    const e = makeNode("e", 260, 160);
    const nodes = [a, b, c, d, e];

    expect(findNextFocusNode(nodes, a, "ArrowRight")?.event.id).toBe("b");
    expect(findNextFocusNode(nodes, c, "ArrowLeft")?.event.id).toBe("b");
    expect(findNextFocusNode(nodes, a, "ArrowDown")?.event.id).toBe("d");
    expect(findNextFocusNode(nodes, d, "ArrowUp")?.event.id).toBe("a");
    expect(findNextFocusNode(nodes, a, "ArrowLeft")).toBeNull();
    expect(findNextFocusNode(nodes, a, "ArrowUp")).toBeNull();
  });

  it("prefers aligned candidates over closer off-axis nodes", () => {
    const origin = makeNode("origin", 0, 0);
    const aligned = makeNode("aligned", 320, 0);
    const offAxis = makeNode("off-axis", 120, 180);

    expect(
      findNextFocusNode([origin, aligned, offAxis], origin, "ArrowRight")?.event
        .id,
    ).toBe("aligned");
  });
});
