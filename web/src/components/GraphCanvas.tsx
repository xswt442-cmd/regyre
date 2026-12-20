import {
  forwardRef,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { GraphData } from "../lib/books";
import { eventTitle as formatEventTitle } from "../lib/format";
import {
  buildGraphLayout,
  type GraphLayout,
  type GraphLayoutNode,
} from "../lib/graphLayout";
import "../styles/graph-canvas.css";

const MIN_ZOOM = 0.005;
const MAX_ZOOM = 2.5;
const ZOOM_STEP = 1.2;
const VIEWPORT_MARGIN = 48;
const LANE_LABEL_HEIGHT = 22;

export interface GraphCanvasHandle {
  zoomBy(factor: number): void;
  fit(): void;
  locate(eventId: string): void;
  focusNode(eventId: string): void;
}

export interface GraphCanvasProps {
  graph: GraphData;
  activeBranchId: string;
  selectedEventId: string | null;
  onSelect: (eventId: string) => void;
  onZoomChange?: (percentage: number) => void;
}

interface ViewportSize {
  width: number;
  height: number;
}

interface PanState {
  pointerId: number;
  startX: number;
  startY: number;
  scrollLeft: number;
  scrollTop: number;
}

function clampZoom(value: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, value));
}

function eventTitle(node: GraphLayoutNode): string {
  return formatEventTitle(node.event);
}

function eventKind(node: GraphLayoutNode): string {
  return node.event.kind === "baseline" ? "基线记录" : "推演记录";
}

function findNodeButton(
  viewport: HTMLDivElement,
  eventId: string,
): HTMLButtonElement | null {
  return (
    Array.from(
      viewport.querySelectorAll<HTMLButtonElement>("[data-event-id]"),
    ).find((button) => button.dataset.eventId === eventId) ?? null
  );
}

const GraphCanvas = forwardRef<GraphCanvasHandle, GraphCanvasProps>(
  function GraphCanvas(
    {
      graph,
      activeBranchId,
      selectedEventId,
      onSelect,
      onZoomChange,
    },
    ref,
  ) {
    const reactId = useId();
    const markerToken =
      reactId.replace(/[^a-zA-Z0-9_-]/g, "") || "canvas";
    const predecessorMarkerId = `graph-predecessor-arrow-${markerToken}`;
    const causalMarkerId = `graph-causal-arrow-${markerToken}`;
    const viewportRef = useRef<HTMLDivElement>(null);
    const panRef = useRef<PanState | null>(null);
    const didInitialPositionRef = useRef(false);
    const lastBookIdRef = useRef<string | null>(null);
    const pendingFramesRef = useRef<number[]>([]);
    const scrollFrameRef = useRef<number | null>(null);
    const laneLabelRefs = useRef<Map<string, HTMLDivElement>>(new Map());
    const [zoom, setZoom] = useState(1);
    const zoomRef = useRef(zoom);
    zoomRef.current = zoom;
    const [isPanning, setIsPanning] = useState(false);
    const [viewportSize, setViewportSize] = useState<ViewportSize>({
      width: 0,
      height: 0,
    });

    const cancelPendingFrames = useCallback((): void => {
      for (const frame of pendingFramesRef.current) {
        window.cancelAnimationFrame(frame);
      }
      pendingFramesRef.current = [];
    }, []);

    const scheduleAfterZoom = useCallback(
      (callback: () => void): void => {
        cancelPendingFrames();
        const outer = window.requestAnimationFrame(() => {
          const inner = window.requestAnimationFrame(() => {
            pendingFramesRef.current = [];
            callback();
          });
          pendingFramesRef.current = [inner];
        });
        pendingFramesRef.current = [outer];
      },
      [cancelPendingFrames],
    );

    const layoutResult = useMemo<{
      layout: GraphLayout | null;
      error: string | null;
    }>(() => {
      try {
        return {
          layout: buildGraphLayout(graph),
          error: null,
        };
      } catch (error) {
        return {
          layout: null,
          error:
            error instanceof Error
              ? error.message
              : "无法生成关系图布局。",
        };
      }
    }, [graph]);
    const layout = layoutResult.layout;
    const layoutRef = useRef(layout);
    layoutRef.current = layout;
    const forkEventIds = useMemo(
      () =>
        new Set(
          graph.branches
            .map((branch) => branch.forkEventId)
            .filter((eventId): eventId is string => Boolean(eventId)),
        ),
      [graph.branches],
    );

    const syncLaneLabels = useCallback((): void => {
      const viewport = viewportRef.current;
      const currentLayout = layoutRef.current;
      const currentZoom = zoomRef.current;
      if (!viewport || !currentLayout) {
        return;
      }
      const viewHeight = viewport.clientHeight;
      const scrollTop = viewport.scrollTop;
      for (const lane of currentLayout.lanes) {
        const el = laneLabelRefs.current.get(lane.branchId);
        if (!el) {
          continue;
        }
        const laneTop = lane.y * currentZoom - scrollTop;
        const laneHeight = lane.height * currentZoom;
        const laneBottom = laneTop + laneHeight;
        const intersects = laneBottom > 0 && laneTop < viewHeight;
        if (!intersects || laneHeight < LANE_LABEL_HEIGHT) {
          el.style.visibility = "hidden";
          continue;
        }
        const maxTop = Math.max(laneTop, laneBottom - LANE_LABEL_HEIGHT);
        const clampedTop = Math.min(maxTop, Math.max(laneTop, 0));
        el.style.visibility = "visible";
        el.style.transform = `translate3d(0, ${clampedTop}px, 0)`;
      }
    }, []);

    const scrollNodeIntoView = useCallback(
      (node: GraphLayoutNode, targetZoom: number): void => {
        const viewport = viewportRef.current;
        if (!viewport || !layoutRef.current) {
          return;
        }

        const applyScroll = (): void => {
          const centerX = (node.x + node.width / 2) * targetZoom;
          const centerY = (node.y + node.height / 2) * targetZoom;
          const maxLeft = Math.max(0, viewport.scrollWidth - viewport.clientWidth);
          const maxTop = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
          viewport.scrollLeft = Math.min(
            maxLeft,
            Math.max(0, centerX - viewport.clientWidth / 2),
          );
          viewport.scrollTop = Math.min(
            maxTop,
            Math.max(0, centerY - viewport.clientHeight / 2),
          );
          syncLaneLabels();
        };

        if (targetZoom === zoomRef.current) {
          applyScroll();
          return;
        }

        setZoom(targetZoom);
        scheduleAfterZoom(applyScroll);
      },
      [scheduleAfterZoom, syncLaneLabels],
    );

    const fit = useCallback((): void => {
      const viewport = viewportRef.current;
      const currentLayout = layoutRef.current;
      if (!viewport || !currentLayout) {
        return;
      }

      const availableWidth = Math.max(1, viewport.clientWidth - VIEWPORT_MARGIN);
      const availableHeight = Math.max(1, viewport.clientHeight - VIEWPORT_MARGIN);
      const nextZoom = clampZoom(
        Math.min(
          availableWidth / currentLayout.width,
          availableHeight / currentLayout.height,
          1,
        ),
      );

      setZoom(nextZoom);
      scheduleAfterZoom(() => {
        viewport.scrollLeft = Math.max(
          0,
          (currentLayout.width * nextZoom - viewport.clientWidth) / 2,
        );
        viewport.scrollTop = Math.max(
          0,
          (currentLayout.height * nextZoom - viewport.clientHeight) / 2,
        );
        syncLaneLabels();
      });
    }, [scheduleAfterZoom, syncLaneLabels]);

    const locate = useCallback(
      (eventId: string): void => {
        const currentLayout = layoutRef.current;
        if (!currentLayout) {
          return;
        }
        const node = currentLayout.nodeById.get(eventId);
        if (!node) {
          return;
        }
        const currentZoom = zoomRef.current;
        scrollNodeIntoView(node, currentZoom < 0.65 ? 0.8 : currentZoom);
      },
      [scrollNodeIntoView],
    );

    const zoomAt = useCallback(
      (factor: number, clientX?: number, clientY?: number): void => {
        const viewport = viewportRef.current;
        if (!viewport) {
          return;
        }
        const currentZoom = zoomRef.current;
        const nextZoom = clampZoom(currentZoom * factor);
        if (nextZoom === currentZoom) {
          return;
        }

        const bounds = viewport.getBoundingClientRect();
        const anchorX =
          clientX === undefined ? viewport.clientWidth / 2 : clientX - bounds.left;
        const anchorY =
          clientY === undefined ? viewport.clientHeight / 2 : clientY - bounds.top;
        const worldX = (viewport.scrollLeft + anchorX) / currentZoom;
        const worldY = (viewport.scrollTop + anchorY) / currentZoom;

        zoomRef.current = nextZoom;
        setZoom(nextZoom);
        scheduleAfterZoom(() => {
          viewport.scrollLeft = Math.max(0, worldX * nextZoom - anchorX);
          viewport.scrollTop = Math.max(0, worldY * nextZoom - anchorY);
          syncLaneLabels();
        });
      },
      [scheduleAfterZoom, syncLaneLabels],
    );

    const zoomBy = useCallback(
      (factor: number): void => {
        zoomAt(factor);
      },
      [zoomAt],
    );

    const focusNode = useCallback(
      (eventId: string): void => {
        const viewport = viewportRef.current;
        if (!viewport) {
          return;
        }
        locate(eventId);
        const frame = window.requestAnimationFrame(() => {
          findNodeButton(viewport, eventId)?.focus({
            preventScroll: true,
          });
        });
        pendingFramesRef.current.push(frame);
      },
      [locate],
    );

    useImperativeHandle(
      ref,
      () => ({
        zoomBy,
        fit,
        locate,
        focusNode,
      }),
      [fit, focusNode, locate, zoomBy],
    );

    useEffect(() => {
      return () => {
        cancelPendingFrames();
        if (scrollFrameRef.current !== null) {
          window.cancelAnimationFrame(scrollFrameRef.current);
          scrollFrameRef.current = null;
        }
      };
    }, [cancelPendingFrames]);

    useEffect(() => {
      if (lastBookIdRef.current !== graph.book.id) {
        lastBookIdRef.current = graph.book.id;
        didInitialPositionRef.current = false;
        setZoom(1);
      }
    }, [graph.book.id]);

    useLayoutEffect(() => {
      const viewport = viewportRef.current;
      if (!viewport) {
        return;
      }

      const updateSize = (): void => {
        const nextSize = {
          width: viewport.clientWidth,
          height: viewport.clientHeight,
        };
        setViewportSize((current) =>
          current.width === nextSize.width &&
          current.height === nextSize.height
            ? current
            : nextSize,
        );
        syncLaneLabels();
      };

      updateSize();
      const observer = new window.ResizeObserver(updateSize);
      observer.observe(viewport);
      return () => {
        observer.disconnect();
      };
    }, [syncLaneLabels]);

    useEffect(() => {
      onZoomChange?.(Math.round(zoom * 100));
      syncLaneLabels();
    }, [onZoomChange, syncLaneLabels, zoom]);

    useLayoutEffect(() => {
      void layout;
      syncLaneLabels();
    }, [layout, syncLaneLabels]);

    useEffect(() => {
      if (
        !layout ||
        viewportSize.width === 0 ||
        viewportSize.height === 0 ||
        didInitialPositionRef.current
      ) {
        return;
      }

      didInitialPositionRef.current = true;
      const selectedNode =
        selectedEventId === null
          ? undefined
          : layout.nodeById.get(selectedEventId);
      const activeBranch = graph.branches.find(
        (branch) => branch.id === activeBranchId,
      );
      const activeHeadNode = activeBranch?.headEventId
        ? layout.nodeById.get(activeBranch.headEventId)
        : undefined;
      const initialNode =
        selectedNode ??
        activeHeadNode ??
        layout.nodes
          .filter((node) => node.branchId === activeBranchId)
          .sort((left, right) => right.depth - left.depth)[0];

      if (initialNode) {
        locate(initialNode.event.id);
      } else {
        // biome-ignore lint/suspicious/noFocusedTests: fit() zooms graph to viewport
        fit();
      }
    }, [
      activeBranchId,
      fit,
      graph.branches,
      layout,
      locate,
      selectedEventId,
      viewportSize.height,
      viewportSize.width,
    ]);

    useEffect(() => {
      const viewport = viewportRef.current;
      if (!viewport) {
        return;
      }

      const handleWheel = (event: WheelEvent): void => {
        if (!event.ctrlKey && !event.metaKey) {
          return;
        }
        event.preventDefault();
        zoomAt(
          event.deltaY < 0 ? 1.12 : 0.9,
          event.clientX,
          event.clientY,
        );
      };

      viewport.addEventListener("wheel", handleWheel, {
        passive: false,
      });
      return () => {
        viewport.removeEventListener("wheel", handleWheel);
      };
    }, [zoomAt]);

    function handlePointerDown(
      event: ReactPointerEvent<HTMLDivElement>,
    ): void {
      if (
        event.button !== 0 ||
        event.pointerType !== "mouse" ||
        (event.target instanceof Element &&
          event.target.closest("[data-event-id]"))
      ) {
        return;
      }

      const viewport = event.currentTarget;
      panRef.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        scrollLeft: viewport.scrollLeft,
        scrollTop: viewport.scrollTop,
      };
      setIsPanning(true);
      viewport.setPointerCapture(event.pointerId);
      event.preventDefault();
    }

    function handlePointerMove(
      event: ReactPointerEvent<HTMLDivElement>,
    ): void {
      const pan = panRef.current;

      if (!pan || pan.pointerId !== event.pointerId) {
        return;
      }

      event.currentTarget.scrollLeft =
        pan.scrollLeft - (event.clientX - pan.startX);
      event.currentTarget.scrollTop =
        pan.scrollTop - (event.clientY - pan.startY);
    }

    function endPan(event: ReactPointerEvent<HTMLDivElement>): void {
      const pan = panRef.current;

      if (!pan || pan.pointerId !== event.pointerId) {
        return;
      }

      panRef.current = null;
      setIsPanning(false);

      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    }

    function moveNodeFocus(
      currentNode: GraphLayoutNode,
      key: string,
    ): void {
      if (!layout) {
        return;
      }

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
      const candidates = layout.nodes
        .filter((node) => node.event.id !== currentNode.event.id)
        .map((node) => {
          const deltaX =
            node.x + node.width / 2 - originX;
          const deltaY =
            node.y + node.height / 2 - originY;
          const primary =
            deltaX * direction.x + deltaY * direction.y;
          const secondary =
            Math.abs(deltaX * direction.y) +
            Math.abs(deltaY * direction.x);

          return {
            node,
            primary,
            secondary,
          };
        })
        .filter((candidate) => candidate.primary > 1)
        .sort(
          (left, right) =>
            left.primary + left.secondary * 1.8 -
              (right.primary + right.secondary * 1.8) ||
            left.node.event.id.localeCompare(right.node.event.id),
        );
      const nextNode = candidates[0]?.node;

      if (nextNode) {
        focusNode(nextNode.event.id);
      }
    }

    function handleNodeKeyDown(
      event: KeyboardEvent<HTMLButtonElement>,
      node: GraphLayoutNode,
    ): void {
      if (
        event.key === "ArrowRight" ||
        event.key === "ArrowLeft" ||
        event.key === "ArrowUp" ||
        event.key === "ArrowDown"
      ) {
        event.preventDefault();
        event.stopPropagation();
        moveNodeFocus(node, event.key);
      }
    }

    function handleViewportKeyDown(
      event: KeyboardEvent<HTMLDivElement>,
    ): void {
      const viewport = event.currentTarget;

      if (!event.ctrlKey && !event.metaKey && !event.altKey) {
        if (event.key === "+" || event.key === "=") {
          event.preventDefault();
          zoomBy(ZOOM_STEP);
          return;
        }

        if (event.key === "-" || event.key === "_") {
          event.preventDefault();
          zoomBy(1 / ZOOM_STEP);
          return;
        }

        if (event.key === "0") {
          event.preventDefault();
          // biome-ignore lint/suspicious/noFocusedTests: fit() zooms graph to viewport
          fit();
          return;
        }
      }

      if (event.target !== event.currentTarget) {
        return;
      }

      if (
        event.key === "ArrowRight" ||
        event.key === "ArrowLeft" ||
        event.key === "ArrowUp" ||
        event.key === "ArrowDown"
      ) {
        event.preventDefault();
        const step = 72;

        if (event.key === "ArrowRight") {
          viewport.scrollLeft += step;
        } else if (event.key === "ArrowLeft") {
          viewport.scrollLeft -= step;
        } else if (event.key === "ArrowDown") {
          viewport.scrollTop += step;
        } else {
          viewport.scrollTop -= step;
        }
      }
    }

    function handleViewportScroll(): void {
      if (scrollFrameRef.current !== null) {
        return;
      }
      scrollFrameRef.current = window.requestAnimationFrame(() => {
        scrollFrameRef.current = null;
        syncLaneLabels();
      });
    }

    const focusedEventIds = useMemo(() => {
      const focused = new Set<string>();
      if (!layout || !selectedEventId) {
        return focused;
      }
      let currentId: string | null = selectedEventId;
      while (currentId && !focused.has(currentId)) {
        focused.add(currentId);
        currentId = layout.nodeById.get(currentId)?.event.predecessorId ?? null;
      }
      for (const edge of layout.causalEdges) {
        if (edge.sourceEventId === selectedEventId) {
          focused.add(edge.targetEventId);
        }
        if (edge.targetEventId === selectedEventId) {
          focused.add(edge.sourceEventId);
        }
      }
      return focused;
    }, [layout, selectedEventId]);

    if (!layout) {
      return (
        <section className="graph-shell" aria-label="史书关系图">
          <div className="graph-error" role="alert">
            <strong>无法排布关系图</strong>
            <p>{layoutResult.error}</p>
          </div>
        </section>
      );
    }

    return (
      <section className="graph-shell" aria-label="史书关系图">
        <div className="graph-frame">
          {/* biome-ignore lint/a11y/useSemanticElements: div viewport preserves overflow layout contract */}
          <div
            ref={viewportRef}
            className={`graph-viewport${isPanning ? " graph-viewport--panning" : ""}`}
            role="region"
            aria-label="可平移缩放的关系图"
            // biome-ignore lint/a11y/noNoninteractiveTabindex: scrollable graph viewport supports keyboard arrow panning
            tabIndex={0}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={endPan}
            onPointerCancel={endPan}
            onKeyDown={handleViewportKeyDown}
            onScroll={handleViewportScroll}
          >
            <div
              className="graph-scroll-space"
              style={{
                width: layout.width * zoom,
                height: layout.height * zoom,
              }}
            >
              <div
                className="graph-canvas"
                style={{
                  width: layout.width,
                  height: layout.height,
                  transform: `scale(${zoom})`,
                }}
              >
                <svg
                  className="graph-edges"
                  width={layout.width}
                  height={layout.height}
                  viewBox={`0 0 ${layout.width} ${layout.height}`}
                  aria-hidden="true"
                >
                  <defs>
                    <marker
                      id={predecessorMarkerId}
                      viewBox="0 0 10 10"
                      refX="9"
                      refY="5"
                      markerWidth="9"
                      markerHeight="9"
                      orient="auto"
                      markerUnits="userSpaceOnUse"
                    >
                      <path
                        className="graph-marker graph-marker--predecessor"
                        d="M 0 0 L 10 5 L 0 10 Z"
                      />
                    </marker>
                    <marker
                      id={causalMarkerId}
                      viewBox="0 0 10 10"
                      refX="9"
                      refY="5"
                      markerWidth="9"
                      markerHeight="9"
                      orient="auto"
                      markerUnits="userSpaceOnUse"
                    >
                      <path
                        className="graph-marker graph-marker--causal"
                        d="M 0 0 L 10 5 L 0 10 Z"
                      />
                    </marker>
                  </defs>

                  <g className="graph-lane-bands">
                    {layout.lanes.map((lane) => (
                      <rect
                        className={`graph-lane-band${lane.branchId === activeBranchId ? " graph-lane-band--active" : ""}`}
                        key={lane.branchId}
                        data-branch-id={lane.branchId}
                        x="0"
                        y={lane.y}
                        width={layout.width}
                        height={lane.height}
                      />
                    ))}
                  </g>

                  <g className="graph-predecessor-edges">
                    {layout.predecessorEdges.map((edge) => {
                      const focused = !selectedEventId || (
                        focusedEventIds.has(edge.sourceEventId) &&
                        focusedEventIds.has(edge.targetEventId)
                      );
                      return (
                        <path
                          className={`graph-edge graph-edge--predecessor${focused ? "" : " graph-edge--dimmed"}`}
                          key={`${edge.sourceEventId}-${edge.targetEventId}`}
                          data-edge-kind="predecessor"
                          data-source-event-id={edge.sourceEventId}
                          data-target-event-id={edge.targetEventId}
                          d={edge.path}
                          markerEnd={`url(#${predecessorMarkerId})`}
                        />
                      );
                    })}
                  </g>

                  <g className="graph-causal-edges">
                    {layout.causalEdges.map((edge) => {
                      const directCausal =
                        selectedEventId !== null &&
                        (edge.sourceEventId === selectedEventId ||
                          edge.targetEventId === selectedEventId);
                      const focused =
                        !selectedEventId ||
                        directCausal ||
                        (focusedEventIds.has(edge.sourceEventId) &&
                          focusedEventIds.has(edge.targetEventId));
                      return (
                        <path
                          className={`graph-edge graph-edge--causal${
                            focused && selectedEventId
                              ? " graph-edge--causal-focused"
                              : ""
                          }${focused ? "" : " graph-edge--dimmed"}`}
                          key={`${edge.sourceEventId}-${edge.targetEventId}`}
                          data-edge-kind="causal"
                          data-source-event-id={edge.sourceEventId}
                          data-target-event-id={edge.targetEventId}
                          d={edge.path}
                          markerEnd={`url(#${causalMarkerId})`}
                        >
                          <title>{edge.explanation}</title>
                        </path>
                      );
                    })}
                  </g>
                </svg>

                {layout.nodes.map((node) => {
                  const selected =
                    node.event.id === selectedEventId;
                  const dimmed =
                    selectedEventId !== null && !focusedEventIds.has(node.event.id);
                  const active =
                    node.branchId === activeBranchId;
                  const lane =
                    layout.lanes[node.laneIndex]?.name ?? "未知分支";
                  const displayTime =
                    node.event.displayTime?.trim() ?? "";
                  const title = eventTitle(node);
                  const accessibleLabel = [
                    title,
                    eventKind(node),
                    lane,
                    active ? "当前分支" : "",
                    displayTime,
                  ]
                    .filter(Boolean)
                    .join("，");

                  return (
                    <button
                      className={`graph-node${selected ? " graph-node--selected" : ""}${active ? " graph-node--active-branch" : ""}${forkEventIds.has(node.event.id) ? " graph-node--fork-anchor" : ""}${dimmed ? " graph-node--dimmed" : ""}`}
                      key={node.event.id}
                      type="button"
                      data-event-id={node.event.id}
                      style={{
                        left: node.x,
                        top: node.y,
                        width: node.width,
                        height: node.height,
                      }}
                      onClick={() => onSelect(node.event.id)}
                      onKeyDown={(event) =>
                        handleNodeKeyDown(event, node)
                      }
                      aria-pressed={selected}
                      aria-label={accessibleLabel}
                      title={title}
                    >
                      <span className="graph-node__kind">
                        {eventKind(node)}
                      </span>
                      <span className="graph-node__title">
                        {title}
                      </span>
                      <span className="graph-node__meta">
                        {displayTime || lane}
                      </span>
                    </button>
                  );
                })}

                {layout.nodes.length === 0 && (
                  <p
                    className="graph-empty-note"
                    style={{ left: 184, top: 42 }}
                  >
                    还没有事件。分支泳道会保留在这里。
                  </p>
                )}
              </div>
            </div>
          </div>

          {/* biome-ignore lint/a11y/useSemanticElements: overlay container preserves absolute lane positioning */}
          <div
            className="graph-lane-overlay"
            role="list"
            aria-label="分支泳道"
          >
            {layout.lanes.map((lane) => (
              // biome-ignore lint/a11y/useSemanticElements: lane label overlay item matches role="list" parent
              <div
                ref={(el) => {
                  if (el) {
                    laneLabelRefs.current.set(lane.branchId, el);
                  } else {
                    laneLabelRefs.current.delete(lane.branchId);
                  }
                }}
                className={`graph-lane-label${lane.branchId === activeBranchId ? " graph-lane-label--active" : ""}`}
                key={lane.branchId}
                data-branch-lane-id={lane.branchId}
                style={{ top: 0, visibility: "hidden" }}
                role="listitem"
              >
                <span>{lane.name}</span>
              </div>
            ))}
          </div>

        </div>
      </section>
    );
  },
);

GraphCanvas.displayName = "GraphCanvas";

export default GraphCanvas;
