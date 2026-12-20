import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import AgentHandoff from "../components/AgentHandoff";
import ForkForm from "../components/ForkForm";
import GraphCanvas, {
  type GraphCanvasHandle,
} from "../components/GraphCanvas";
import { comparisonPair } from "../lib/comparison";
import {
  branchLabel,
  eventKindLabel,
  eventTitle,
} from "../lib/format";
import {
  fetchGraph,
  forkBranch,
  getRequestErrorMessage,
  safeHttpUrl,
  type Branch,
  type ChronicleEvent,
  type ForkInput,
  type GraphData,
  type GraphEdge,
} from "../lib/books";
import {
  AppLink,
  bookPath,
  comparePath,
  getLocationSnapshot,
  graphPath,
  navigate,
  readLastLocation,
  saveLastLocation,
  useDocumentTitle,
} from "../lib/routing";
import { useFocusTrap } from "../lib/useFocusTrap";
import { useSession } from "../lib/session";
import "../styles/graph-page.css";

interface GraphPageProps {
  bookId: string;
  branchParam: string | null;
  eventParam: string | null;
}

type GraphState =
  | { status: "loading" }
  | { status: "ready"; data: GraphData }
  | { status: "error"; message: string };

interface GraphLocation {
  branch: Branch | null;
  event: ChronicleEvent | null;
  invalidBranch: boolean;
  invalidEvent: boolean;
  switchedBranch: boolean;
}

function visibleEventIds(
  data: GraphData,
  branch: Branch,
): Set<string> {
  const predecessorByTarget = new Map<string, string>();

  for (const edge of data.predecessors) {
    predecessorByTarget.set(edge.targetEventId, edge.sourceEventId);
  }

  const visible = new Set<string>();
  let eventId = branch.headEventId;

  while (eventId && !visible.has(eventId)) {
    visible.add(eventId);
    eventId = predecessorByTarget.get(eventId) ?? null;
  }

  return visible;
}

function eventBranch(
  data: GraphData,
  eventId: string,
  preferredBranchId?: string | null,
): Branch | null {
  const event = data.events.find((item) => item.id === eventId);

  if (!event) {
    return null;
  }

  if (preferredBranchId) {
    const preferred = data.branches.find(
      (branch) => branch.id === preferredBranchId,
    );

    if (preferred && visibleEventIds(data, preferred).has(eventId)) {
      return preferred;
    }
  }

  const owner = data.branches.find(
    (branch) => branch.id === event.branchId,
  );

  if (owner && visibleEventIds(data, owner).has(eventId)) {
    return owner;
  }

  return (
    data.branches.find((branch) =>
      visibleEventIds(data, branch).has(eventId),
    ) ?? null
  );
}

function resolveLocation(
  data: GraphData,
  branchParam: string | null,
  eventParam: string | null,
): GraphLocation {
  const requestedBranch = branchParam
    ? data.branches.find((branch) => branch.id === branchParam) ?? null
    : null;
  const baseline =
    data.branches.find(
      (branch) => branch.id === data.book.baselineBranchId,
    ) ??
    data.branches.find((branch) => branch.baseline) ??
    data.branches[0] ??
    null;
  const preferredBranch = requestedBranch ?? baseline;
  const requestedEvent = eventParam
    ? data.events.find((event) => event.id === eventParam) ?? null
    : null;

  if (!requestedEvent) {
    return {
      branch: preferredBranch,
      event: null,
      invalidBranch: Boolean(branchParam && !requestedBranch),
      invalidEvent: Boolean(eventParam && !requestedEvent),
      switchedBranch: false,
    };
  }

  if (
    preferredBranch &&
    visibleEventIds(data, preferredBranch).has(requestedEvent.id)
  ) {
    return {
      branch: preferredBranch,
      event: requestedEvent,
      invalidBranch: Boolean(branchParam && !requestedBranch),
      invalidEvent: false,
      switchedBranch: false,
    };
  }

  const owner = eventBranch(
    data,
    requestedEvent.id,
    preferredBranch?.id,
  );

  if (!owner) {
    return {
      branch: preferredBranch,
      event: null,
      invalidBranch: Boolean(branchParam && !requestedBranch),
      invalidEvent: true,
      switchedBranch: false,
    };
  }

  return {
    branch: owner,
    event: requestedEvent,
    invalidBranch: Boolean(branchParam && !requestedBranch),
    invalidEvent: false,
    switchedBranch: owner.id !== preferredBranch?.id,
  };
}

function branchLineage(
  branches: Branch[],
  activeBranch: Branch | null,
): Branch[] {
  if (!activeBranch) {
    return [];
  }

  const branchesById = new Map(
    branches.map((branch) => [branch.id, branch]),
  );
  const lineage: Branch[] = [];
  const visited = new Set<string>();
  let cursor: Branch | null = activeBranch;

  while (cursor && !visited.has(cursor.id)) {
    lineage.push(cursor);
    visited.add(cursor.id);
    cursor = cursor.parentBranchId
      ? branchesById.get(cursor.parentBranchId) ?? null
      : null;
  }

  return lineage;
}

function GraphLoading() {
  return (
    <main className="graph-page" id="main-content">
      <p className="visually-hidden" role="status">
        正在读取全书图。
      </p>
      <div className="graph-loading" aria-hidden="true">
        <span className="skeleton-line graph-loading__title" />
        <span className="skeleton-line graph-loading__toolbar" />
        <span className="skeleton-line graph-loading__stage" />
      </div>
    </main>
  );
}

export default function GraphPage({
  bookId,
  branchParam,
  eventParam,
}: GraphPageProps) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  const detailHeadingRef = useRef<HTMLHeadingElement>(null);
  const forkButtonRef = useRef<HTMLButtonElement>(null);
  const forkRefreshControllerRef = useRef<AbortController | null>(null);
  const handoffCloseRef = useRef<HTMLButtonElement>(null);
  const handoffDialogRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<GraphCanvasHandle>(null);
  const [requestKey, setRequestKey] = useState(0);
  const [state, setState] = useState<GraphState>({ status: "loading" });
  const [notice, setNotice] = useState<string | null>(null);
  const [copyMessage, setCopyMessage] = useState<string | null>(null);
  const { canWrite } = useSession();
  const [zoomPercentage, setZoomPercentage] = useState(100);
  const [forkOpen, setForkOpen] = useState(false);
  const [handoffOpen, setHandoffOpen] = useState(false);
  const detailPanelRef = useRef<HTMLElement>(null);
  const [isNarrow, setIsNarrow] = useState(() =>
    typeof window !== "undefined" ? window.matchMedia("(max-width: 900px)").matches : false,
  );

  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }
    const mq = window.matchMedia("(max-width: 900px)");
    const update = () => setIsNarrow(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);

  const data = state.status === "ready" ? state.data : null;
  const location = useMemo(
    () => (data ? resolveLocation(data, branchParam, eventParam) : null),
    [data, branchParam, eventParam],
  );
  const activeBranch = location?.branch ?? null;
  const selectedEvent = location?.event ?? null;
  const selectedEventId = selectedEvent?.id ?? null;
  const invalidBranch = location?.invalidBranch ?? false;
  const invalidEvent = location?.invalidEvent ?? false;
  const switchedBranch = location?.switchedBranch ?? false;
  const eventById = useMemo(
    () => new Map(data?.events.map((event) => [event.id, event]) ?? []),
    [data],
  );
  const lineage = useMemo(
    () => (data ? branchLineage(data.branches, activeBranch) : []),
    [data, activeBranch],
  );
  const visibleHistory = useMemo(
    () => (data && activeBranch ? visibleEventIds(data, activeBranch) : null),
    [data, activeBranch],
  );
  const ancestorHypotheses = useMemo(
    () =>
      lineage
        .slice(1)
        .filter(
          (branch) => branch.forkEventId && visibleHistory?.has(branch.forkEventId),
        ),
    [lineage, visibleHistory],
  );
  const selectedCausality = useMemo(
    () =>
      data && selectedEvent
        ? data.causality.filter(
            (edge) =>
              edge.sourceEventId === selectedEvent.id ||
              edge.targetEventId === selectedEvent.id,
          )
        : [],
    [data, selectedEvent],
  );
  const selectedBranch = useMemo(
    () =>
      data && selectedEvent
        ? data.branches.find((branch) => branch.id === selectedEvent.branchId) ?? null
        : null,
    [data, selectedEvent],
  );
  const forkHypothesis =
    activeBranch?.forkEventId === selectedEventId
      ? activeBranch.hypothesis.trim()
      : "";
  const compareBranches = useMemo(
    () =>
      data && activeBranch && selectedEventId
        ? comparisonPair(data.branches, selectedEventId, activeBranch.id)
        : null,
    [data, activeBranch, selectedEventId],
  );
  const headEvent =
    activeBranch?.headEventId
      ? eventById.get(activeBranch.headEventId) ?? null
      : null;
  const graphTitle =
    data?.book.title.trim() || (data ? "未命名史书" : "正在读取全书图");

  useDocumentTitle(`${graphTitle} · 全书图 · regyre`);

  useEffect(() => {
    if (state.status !== "loading") {
      headingRef.current?.focus();
    }
  }, [state.status]);

  const closeHandoff = useCallback(() => setHandoffOpen(false), []);
  useFocusTrap({
    active: handoffOpen,
    containerRef: handoffDialogRef,
    initialFocusRef: handoffCloseRef,
    onEscape: closeHandoff,
  });

  const closeDetail = useCallback((): void => {
    const focusEventId = selectedEventId;

    setForkOpen(false);
    navigate(graphPath(bookId, activeBranch?.id ?? null, null), {
      replace: true,
      scroll: false,
    });

    if (focusEventId) {
      window.requestAnimationFrame(() => {
        canvasRef.current?.focusNode(focusEventId);
      });
    }
  }, [activeBranch?.id, bookId, selectedEventId]);

  const handleNarrowDetailEscape = useCallback(() => {
    if (forkOpen) {
      setForkOpen(false);
      window.requestAnimationFrame(() => {
        forkButtonRef.current?.focus();
      });
      return;
    }
    closeDetail();
  }, [closeDetail, forkOpen]);

  useFocusTrap({
    active: isNarrow && Boolean(selectedEvent) && !handoffOpen,
    containerRef: detailPanelRef,
    initialFocusRef: detailHeadingRef,
    onEscape: handleNarrowDetailEscape,
  });

  useEffect(() => {
    if (isNarrow || !selectedEvent || handoffOpen || forkOpen) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape" || event.defaultPrevented) {
        return;
      }
      if (
        (event.target instanceof Node &&
          document.querySelector(".appearance-menu")?.contains(event.target)) ||
        document.querySelector('[role="dialog"]')
      ) {
        return;
      }
      event.preventDefault();
      closeDetail();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [closeDetail, forkOpen, handoffOpen, isNarrow, selectedEvent]);

  useEffect(() => {
    void requestKey;
    const controller = new AbortController();
    setState({ status: "loading" });
    setNotice(null);
    setForkOpen(false);

    fetchGraph(bookId, controller.signal)
      .then((graph) => {
        if (controller.signal.aborted) {
          return;
        }
        setState({ status: "ready", data: graph });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) {
          return;
        }

        setState({
          status: "error",
          message: getRequestErrorMessage(error),
        });
      });

    return () => {
      controller.abort();
      forkRefreshControllerRef.current?.abort();
      forkRefreshControllerRef.current = null;
    };
  }, [bookId, requestKey]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: depends on activeBranch identity/head fields to avoid needless URL rewrites
  useEffect(() => {
    if (!data || !activeBranch) {
      return;
    }

    if (invalidBranch) {
      setNotice("链接中的分支不存在，已打开事件所属分支或基线。");
    } else if (invalidEvent) {
      setNotice("链接中的事件不存在，已保留当前分支。");
    } else if (switchedBranch) {
      setNotice("已切换到所选事件所属的分支。");
    }

    const targetPath = graphPath(
      bookId,
      activeBranch.id,
      selectedEventId,
    );
    if (selectedEventId) {
      saveLastLocation(bookId, activeBranch.id, selectedEventId);
    } else {
      const lastLocation = readLastLocation(bookId);
      const savedEvent = lastLocation?.branch === activeBranch.id ? lastLocation.event : null;
      if (!savedEvent || !visibleEventIds(data, activeBranch).has(savedEvent)) {
        saveLastLocation(bookId, activeBranch.id, activeBranch.headEventId);
      }
    }

    if (
      branchParam !== activeBranch.id ||
      eventParam !== selectedEventId
    ) {
      navigate(targetPath, { replace: true });
    }
  }, [
    activeBranch?.id,
    activeBranch?.headEventId,
    bookId,
    branchParam,
    data,
    eventParam,
    invalidBranch,
    invalidEvent,
    selectedEventId,
    switchedBranch,
  ]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: locate only when selected event or active branch head changes
  useEffect(() => {
    if (!activeBranch) {
      return;
    }

    const targetEventId =
      selectedEventId ?? activeBranch.headEventId;

    if (!targetEventId) {
      return;
    }

    const frame = window.requestAnimationFrame(() => {
      canvasRef.current?.locate(targetEventId);
    });

    return () => {
      window.cancelAnimationFrame(frame);
    };
  }, [
    activeBranch?.id,
    activeBranch?.headEventId,
    selectedEventId,
  ]);

  useEffect(() => {
    if (!selectedEvent) {
      return;
    }

    const frame = window.requestAnimationFrame(() => {
      detailHeadingRef.current?.focus({ preventScroll: true });
    });

    return () => {
      window.cancelAnimationFrame(frame);
    };
  }, [selectedEvent]);

  useEffect(() => {
    if (!copyMessage) {
      return;
    }

    const timeout = window.setTimeout(() => {
      setCopyMessage(null);
    }, 4000);

    return () => {
      window.clearTimeout(timeout);
    };
  }, [copyMessage]);

  function selectEvent(eventId: string): void {
    if (!data || !activeBranch) {
      return;
    }

    const targetBranch =
      eventBranch(data, eventId, activeBranch.id) ?? activeBranch;

    setForkOpen(false);
    setNotice(null);
    navigate(graphPath(bookId, targetBranch.id, eventId), { scroll: false });
  }

  function handleBranchChange(nextBranchId: string): void {
    const branch = data?.branches.find(
      (item) => item.id === nextBranchId,
    );

    if (!branch) {
      return;
    }

    const headEventId = branch.headEventId;

    setForkOpen(false);
    setNotice(null);
    navigate(graphPath(bookId, branch.id, headEventId), { scroll: false });
  }

  async function copyGraphLink(): Promise<void> {
    const url = new URL(
      graphPath(bookId, activeBranch?.id, selectedEventId),
      window.location.origin,
    ).toString();

    try {
      await navigator.clipboard.writeText(url);
      setCopyMessage("图链接已复制。");
    } catch (error) {
      if (error instanceof DOMException || error instanceof TypeError) {
        setCopyMessage("复制失败。请从地址栏复制当前链接。");
        return;
      }

      throw error;
    }
  }

  async function handleFork(input: ForkInput): Promise<void> {
    if (!activeBranch) {
      throw new Error("当前分支尚未读取完成。");
    }

    const requestLocation = getLocationSnapshot();
    const branch = await forkBranch(bookId, activeBranch.id, input);

    setState((current) => {
      if (current.status !== "ready") {
        return current;
      }

      const branchExists = current.data.branches.some(
        (item) => item.id === branch.id,
      );

      return {
        status: "ready",
        data: {
          ...current.data,
          branches: branchExists
            ? current.data.branches.map((item) =>
                item.id === branch.id ? branch : item,
              )
            : [...current.data.branches, branch],
        },
      };
    });
    if (getLocationSnapshot() !== requestLocation) {
      return;
    }
    setForkOpen(false);
    navigate(
      graphPath(
        bookId,
        branch.id,
        branch.headEventId ?? input.eventId,
      ),
      { scroll: false },
    );
    forkRefreshControllerRef.current?.abort();
    const refreshController = new AbortController();
    forkRefreshControllerRef.current = refreshController;
    fetchGraph(bookId, refreshController.signal)
      .then((freshGraph) => {
        if (refreshController.signal.aborted) {
          return;
        }
        setState({ status: "ready", data: freshGraph });
      })
      .catch(() => undefined);
  }

  if (state.status === "loading") {
    return <GraphLoading />;
  }

  if (state.status === "error") {
    return (
      <main className="graph-page" id="main-content">
        <section className="state-panel state-panel--error" role="alert">
          <h1 ref={headingRef} tabIndex={-1}>
            无法读取全书图
          </h1>
          <p>{state.message}</p>
          <div className="state-panel__actions">
            <button
              className="button button--danger"
              type="button"
              onClick={() => setRequestKey((value) => value + 1)}
            >
              重新读取
            </button>
            <AppLink className="button button--secondary" href={bookPath(bookId)}>
              返回正文
            </AppLink>
          </div>
        </section>
      </main>
    );
  }

  if (!data || data.branches.length === 0) {
    return (
      <main className="graph-page" id="main-content">
        <section className="state-panel state-panel--empty" role="alert">
          <h1 ref={headingRef} tabIndex={-1}>
            这部史书还没有可显示的分支
          </h1>
          <p>重新读取后再试，或返回正文检查史书状态。</p>
          <div className="state-panel__actions">
            <button
              className="button button--secondary"
              type="button"
              onClick={() => setRequestKey((value) => value + 1)}
            >
              重新读取
            </button>
            <AppLink className="button button--primary" href={bookPath(bookId)}>
              返回正文
            </AppLink>
          </div>
        </section>
      </main>
    );
  }

  return (
    <main className="graph-page" id="main-content">
      <header className="graph-header">
        <div className="graph-header__copy">
          <h1 ref={headingRef} tabIndex={-1}>
            {graphTitle}
          </h1>
          <p>
            {data.branches.length} 条分支 · {data.events.length} 个事件
          </p>
        </div>
        <div className="graph-header__actions">
          <AppLink
            className="button button--secondary"
            href={bookPath(
              bookId,
              activeBranch?.id,
              selectedEventId,
            )}
          >
            返回正文
          </AppLink>
          <button
            className="button button--quiet"
            type="button"
            onClick={copyGraphLink}
          >
            复制图链接
          </button>
        </div>
      </header>

      <section className="graph-page-toolbar" aria-label="图工作区控制">
        <div className="graph-page-toolbar__branch">
          <label htmlFor="graph-branch-select">分支</label>
          <select
            className="select"
            id="graph-branch-select"
            value={activeBranch?.id ?? ""}
            onChange={(event) => handleBranchChange(event.target.value)}
          >
            {data.branches.map((branch) => (
              <option value={branch.id} key={branch.id}>
                {branchLabel(branch)}
              </option>
            ))}
          </select>
        </div>

        <ul className="graph-page-legend" aria-label="图例">
          <li>
            <span className="graph-page-legend__line graph-page-legend__line--solid" aria-hidden="true" />
            前驱
          </li>
          <li>
            <span className="graph-page-legend__line graph-page-legend__line--dashed" aria-hidden="true" />
            因果
          </li>
          <li>
            <span className="graph-page-legend__node graph-page-legend__node--active" aria-hidden="true" />
            当前分支
          </li>
          <li>
            <span className="graph-page-legend__node graph-page-legend__node--selected" aria-hidden="true" />
            选中事件
          </li>
        </ul>

        {/* biome-ignore lint/a11y/useSemanticElements: flex toolbar group preserves layout */}
        <div className="graph-page-zoom" role="group" aria-label="图缩放与定位">
          {/* biome-ignore lint/a11y/useSemanticElements: flex stepper group preserves layout */}
          <div
            className="graph-page-zoom__stepper"
            role="group"
            aria-label="缩放"
          >
            <button
              className="graph-page-icon-button"
              type="button"
              onClick={() => canvasRef.current?.zoomBy(0.8)}
              aria-label="缩小"
            >
              −
            </button>
            <output aria-live="polite">
              {Math.round(zoomPercentage)}%
            </output>
            <button
              className="graph-page-icon-button"
              type="button"
              onClick={() => canvasRef.current?.zoomBy(1.2)}
              aria-label="放大"
            >
              +
            </button>
          </div>
          {/* biome-ignore lint/a11y/useSemanticElements: flex action group preserves layout */}
          <div
            className="graph-page-zoom__actions"
            role="group"
            aria-label="图定位"
          >
            <button
              className="button button--secondary graph-page-tool-button"
              type="button"
              onClick={() => canvasRef.current?.fit()}
            >
              适配全图
            </button>
            <button
              className="button button--secondary graph-page-tool-button"
              type="button"
              onClick={() => {
                if (activeBranch?.headEventId) {
                  canvasRef.current?.locate(activeBranch.headEventId);
                }
              }}
              disabled={!activeBranch?.headEventId}
            >
              定位末尾
            </button>
            <button
              className="button button--secondary graph-page-tool-button"
              type="button"
              onClick={() => {
                if (selectedEventId) {
                  canvasRef.current?.locate(selectedEventId);
                }
              }}
              disabled={!selectedEventId}
            >
              定位选中事件
            </button>
            {canWrite && activeBranch && (
              <button
                className="button button--secondary graph-page-tool-button"
                type="button"
                onClick={() => setHandoffOpen(true)}
              >
                交给 Agent 续写
              </button>
            )}
          </div>
        </div>
      </section>

      {canWrite && handoffOpen && activeBranch && (
        <div
          className="login-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="交给 Agent 续写"
          onPointerDown={(event) => {
            if (event.target === event.currentTarget) {
              setHandoffOpen(false);
            }
          }}
        >
          <div className="graph-handoff-drawer" ref={handoffDialogRef}>
            <div className="graph-handoff-drawer__bar">
              <button
                ref={handoffCloseRef}
                className="button button--secondary"
                type="button"
                onClick={() => setHandoffOpen(false)}
              >
                关闭交接面板
              </button>
            </div>
            <AgentHandoff
              key={activeBranch.id}
              defaultOpen
              bookId={bookId}
              bookTitle={graphTitle}
              branch={activeBranch}
              revision={data.book.revision}
              selectedEvent={selectedEvent}
              headEvent={headEvent}
            />
          </div>
        </div>
      )}

      {notice && (
        <div className="graph-notice" role="status">
          <p>{notice}</p>
          <button
            className="text-button"
            type="button"
            onClick={() => setNotice(null)}
          >
            关闭提示
          </button>
        </div>
      )}

      {copyMessage && (
        <p className="graph-copy-status" role="status">
          {copyMessage}
        </p>
      )}

      <div
        className={`graph-workspace${
          selectedEvent ? " graph-workspace--detail" : ""
        }`}
      >
        <section className="graph-stage" aria-label="全书事件图">
          <GraphCanvas
            ref={canvasRef}
            graph={data}
            activeBranchId={activeBranch?.id ?? ""}
            selectedEventId={selectedEventId}
            onSelect={selectEvent}
            onZoomChange={setZoomPercentage}
          />
          {data.events.length === 0 && (
            <div className="graph-empty">
              <p>这部史书还没有事件。</p>
              <AppLink
                className="text-button"
                href={bookPath(bookId, activeBranch?.id)}
              >
                {canWrite ? "返回正文开始记录" : "返回正文"}
              </AppLink>
            </div>
          )}
        </section>

        {selectedEvent && (
          <>
            <button
              className="graph-detail-backdrop"
              type="button"
              onClick={closeDetail}
              aria-hidden="true"
              tabIndex={-1}
            />
            {/* biome-ignore lint/a11y/useAriaPropsSupportedByRole: aside becomes modal dialog on narrow viewports */}
            <aside
              ref={detailPanelRef}
              className="graph-detail"
              role={isNarrow ? "dialog" : undefined}
              aria-modal={isNarrow ? true : undefined}
              aria-labelledby="graph-detail-title"
            >
              <header className="graph-detail__header">
                <div>
                  <p className="graph-detail__kind">
                    {eventKindLabel(selectedEvent.kind, {
                      baselineBranch: activeBranch?.baseline,
                    })}
                  </p>
                  <h2
                    id="graph-detail-title"
                    ref={detailHeadingRef}
                    tabIndex={-1}
                  >
                    {eventTitle(selectedEvent)}
                  </h2>
                </div>
                <button
                  className="graph-detail__close"
                  type="button"
                  onClick={closeDetail}
                  aria-label="关闭事件详情"
                >
                  ×
                </button>
              </header>

              <div className="graph-detail__body">
                {selectedEvent.displayTime?.trim() && (
                  <p className="graph-detail__time">
                    {selectedEvent.displayTime.trim()}
                  </p>
                )}
                <p className="graph-detail__event-body">
                  {selectedEvent.body}
                </p>

                <section
                  className="graph-detail__context"
                  aria-labelledby="graph-context-title"
                >
                  <h3 id="graph-context-title">当前分支</h3>
                  <p className="graph-detail__branch">
                    {activeBranch
                      ? branchLabel(activeBranch)
                      : "未选择分支"}
                  </p>
                  {activeBranch?.hypothesis.trim() ? (
                    <p>{activeBranch.hypothesis.trim()}</p>
                  ) : (
                    <p className="graph-detail__muted">
                      基线沿已记录事件展开。
                    </p>
                  )}
                  {selectedBranch &&
                    selectedBranch.id !== activeBranch?.id && (
                      <p className="graph-detail__muted">
                        事件首次记录于{" "}
                        {branchLabel(selectedBranch)}。
                      </p>
                    )}
                  {ancestorHypotheses.length > 0 && (
                    <details className="graph-ancestors">
                      <summary>
                        祖先假设（{ancestorHypotheses.length}）
                      </summary>
                      <ol>
                        {ancestorHypotheses.map((branch) => (
                          <li key={branch.id}>
                            <strong>
                              {branch.name.trim() || "未命名分支"}
                            </strong>
                            <p>{branch.hypothesis.trim()}</p>
                          </li>
                        ))}
                      </ol>
                    </details>
                  )}
                </section>

                {forkHypothesis && (
                  <section
                    className="graph-detail__hypothesis"
                    aria-labelledby="graph-fork-hypothesis-title"
                  >
                    <h3 id="graph-fork-hypothesis-title">分叉假设</h3>
                    <p>{forkHypothesis}</p>
                  </section>
                )}

                <section
                  className="graph-detail__sources"
                  aria-label={`《${eventTitle(selectedEvent)}》的资料来源`}
                >
                  <h3>资料来源</h3>
                  {selectedEvent.sources.length > 0 ? (
                    <ul>
                      {selectedEvent.sources.map((source, index) => {
                        const href = safeHttpUrl(source.url);

                        return (
                          <li key={`${selectedEvent.id}-${index}`}>
                            <span>
                              {source.label.trim() || "未命名来源"}
                            </span>
                            {href && (
                              <a
                                href={href}
                                target="_blank"
                                rel="noreferrer"
                              >
                                打开来源
                              </a>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  ) : (
                    <p className="graph-detail__muted">未附来源</p>
                  )}
                </section>

                {selectedCausality.length > 0 && (
                  <section
                    className="graph-detail__causality"
                    aria-label="因果关系"
                  >
                    <h3>因果关系</h3>
                    <ul>
                      {selectedCausality.map((edge) => (
                        <li
                          key={`${edge.sourceEventId}-${edge.targetEventId}-${edge.explanation}`}
                        >
                          <p className="graph-causal-path">
                            <CausalEndpointButton
                              edge={edge}
                              eventId={edge.sourceEventId}
                              eventById={eventById}
                              onSelect={selectEvent}
                            />
                            <span aria-hidden="true">→</span>
                            <CausalEndpointButton
                              edge={edge}
                              eventId={edge.targetEventId}
                              eventById={eventById}
                              onSelect={selectEvent}
                            />
                          </p>
                          <p>{edge.explanation}</p>
                        </li>
                      ))}
                    </ul>
                  </section>
                )}

                <div className="graph-detail__actions">
                  {canWrite && (
                    <button
                      ref={forkButtonRef}
                      className="button button--secondary"
                      type="button"
                      onClick={() => setForkOpen((current) => !current)}
                      aria-expanded={forkOpen}
                      aria-controls={`graph-fork-${selectedEvent.id}`}
                    >
                      从此事件分叉
                    </button>
                  )}
                  {compareBranches && (
                    <AppLink
                      className="button button--secondary"
                      href={comparePath(
                        bookId,
                        selectedEvent.id,
                        compareBranches[0],
                        compareBranches[1],
                      )}
                      aria-label={`比较《${eventTitle(selectedEvent)}》之后的两个分支`}
                    >
                      比较后续
                    </AppLink>
                  )}
                  <AppLink
                    className="button button--primary"
                    href={bookPath(
                      bookId,
                      activeBranch?.id,
                      selectedEvent.id,
                    )}
                  >
                    在正文中阅读
                  </AppLink>
                </div>

                {canWrite && forkOpen && activeBranch && (
                  <ForkForm
                    bookId={bookId}
                    parentBranchId={activeBranch.id}
                    event={selectedEvent}
                    formId={`graph-fork-${selectedEvent.id}`}
                    onFork={handleFork}
                    onCancel={() => {
                      setForkOpen(false);
                      window.requestAnimationFrame(() => {
                        forkButtonRef.current?.focus();
                      });
                    }}
                  />
                )}
              </div>
            </aside>
          </>
        )}
      </div>
    </main>
  );
}

interface CausalEndpointButtonProps {
  edge: GraphEdge;
  eventId: string;
  eventById: Map<string, ChronicleEvent>;
  onSelect: (eventId: string) => void;
}

function CausalEndpointButton({
  edge,
  eventId,
  eventById,
  onSelect,
}: CausalEndpointButtonProps) {
  const event = eventById.get(eventId);
  const isSource = edge.sourceEventId === eventId;

  return (
    <button
      className="graph-causal-link"
      type="button"
      onClick={() => onSelect(eventId)}
      aria-label={`${isSource ? "打开因果来源" : "打开因果目标"}《${
        event ? eventTitle(event) : eventId
      }》`}
    >
      {event ? `《${eventTitle(event)}》` : eventId}
    </button>
  );
}
