import {
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useSession } from "../lib/session";
import AgentHandoff from "../components/AgentHandoff";
import {
  fetchGraph,
  getRequestErrorMessage,
  safeHttpUrl,
  type Branch,
  type ChronicleEvent,
  type GraphData,
} from "../lib/books";
import {
  compareBranches,
  comparisonCandidates,
  type ComparisonSide,
} from "../lib/comparison";
import {
  branchLabel,
  eventKindLabel,
  eventTitle,
} from "../lib/format";
import {
  AppLink,
  bookPath,
  comparePath,
  graphPath,
  navigate,
  useDocumentTitle,
} from "../lib/routing";
import "../styles/compare.css";

interface ComparePageProps {
  bookId: string;
  anchorId: string;
  leftId: string;
  rightId: string;
}

type SideName = "left" | "right";

type GraphState =
  | { status: "loading" }
  | { status: "ready"; data: GraphData }
  | { status: "error"; message: string };

interface ComparisonResolution {
  candidates: Branch[];
  comparison: ReturnType<typeof compareBranches> | null;
  error: string | null;
  insufficient: boolean;
}

function resolveComparison(
  graph: GraphData,
  anchorId: string,
  leftId: string,
  rightId: string,
): ComparisonResolution {
  const candidates = comparisonCandidates(graph, anchorId);

  if (candidates.length < 2) {
    return {
      candidates,
      comparison: null,
      error: null,
      insufficient: true,
    };
  }

  try {
    return {
      candidates,
      comparison: compareBranches(
        graph,
        anchorId,
        leftId,
        rightId,
      ),
      error: null,
      insufficient: false,
    };
  } catch (error) {
    if (!(error instanceof Error)) {
      throw error;
    }

    return {
      candidates,
      comparison: null,
      error: error.message || "这个比较链接中的起点或分支无效。",
      insufficient: false,
    };
  }
}

function sideOptions(
  candidates: Branch[],
  current: Branch,
  otherId: string,
): Branch[] {
  const options = candidates.filter(
    (branch) => branch.id === current.id || branch.id !== otherId,
  );

  if (options.some((branch) => branch.id === current.id)) {
    return options;
  }

  return [current, ...options];
}

function activeHypotheses(side: ComparisonSide): Branch[] {
  if (side.hypotheses.length > 0) {
    return side.hypotheses;
  }

  return side.branch.hypothesis.trim() ? [side.branch] : [];
}

type ComparisonGraph = ReturnType<typeof compareBranches>["graph"];

interface CompareEventProps {
  bookId: string;
  eventById: Map<string, ChronicleEvent>;
  causalityByEventId: Map<string, ComparisonGraph["causality"]>;
  event: ChronicleEvent;
  position: string;
  shared: boolean;
  anchor: boolean;
  side?: SideName;
}

function CompareEvent({
  bookId,
  eventById,
  causalityByEventId,
  event,
  position,
  shared,
  anchor,
  side,
}: CompareEventProps) {
  const causalEdges = causalityByEventId.get(event.id) ?? [];
  const eventIdPrefix = side ? `compare-${side}` : "compare-shared";
  const body = event.body.trim() || "这条记录没有正文。";

  return (
    <article
      className={`compare-event${
        anchor ? " compare-event--anchor" : ""
      }`}
      id={`${eventIdPrefix}-event-${event.id}`}
      data-compare-event={event.id}
    >
      <header className="compare-event__header">
        <div className="compare-event__heading">
          <p className="compare-event__position">
            {anchor ? "比较起点" : position}
          </p>
          <h3>{eventTitle(event)}</h3>
        </div>
        <div className="compare-event__meta">
          <span>
            {eventKindLabel(event.kind, {
              shared,
              variant: "compare",
            })}
          </span>
          {event.displayTime?.trim() && (
            <time>{event.displayTime.trim()}</time>
          )}
        </div>
      </header>

      {shared && !anchor ? (
        <details className="compare-event__shared-details">
          <summary>展开共享记录</summary>
          <p className="compare-event__body">{body}</p>
          <EventEvidence
            bookId={bookId}
            eventById={eventById}
            event={event}
            causalEdges={causalEdges}
          />
        </details>
      ) : (
        <>
          <p className="compare-event__body">{body}</p>
          <details className="compare-event__evidence" open={anchor}>
            <summary>
              <span>来源 {event.sources.length}</span>
              <span>因果 {causalEdges.length}</span>
            </summary>
            <EventEvidence
              bookId={bookId}
              eventById={eventById}
              event={event}
              causalEdges={causalEdges}
            />
          </details>
        </>
      )}
    </article>
  );
}

interface EventEvidenceProps {
  bookId: string;
  eventById: Map<string, ChronicleEvent>;
  event: ChronicleEvent;
  causalEdges: ComparisonGraph["causality"];
}

function EventEvidence({
  bookId,
  eventById,
  event,
  causalEdges,
}: EventEvidenceProps) {
  return (
    <div className="compare-evidence">
      <section aria-labelledby={`compare-sources-${event.id}`}>
        <h4 id={`compare-sources-${event.id}`}>资料来源</h4>
        {event.sources.length > 0 ? (
          <ul className="compare-source-list">
            {event.sources.map((source, index) => {
              const href = safeHttpUrl(source.url);
              const label = source.label.trim() || "未命名来源";

              return (
                <li key={`${event.id}-source-${index}`}>
                  <span>{label}</span>
                  {href && (
                    <a href={href} target="_blank" rel="noreferrer">
                      打开来源
                    </a>
                  )}
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="compare-evidence__empty">未附来源。</p>
        )}
      </section>

      <section aria-labelledby={`compare-causality-${event.id}`}>
        <h4 id={`compare-causality-${event.id}`}>因果关系</h4>
        {causalEdges.length > 0 ? (
          <ul className="compare-causal-list">
            {causalEdges.map((edge) => {
              const source = eventById.get(edge.sourceEventId);
              const target = eventById.get(edge.targetEventId);

              return (
                <li
                  key={`${edge.sourceEventId}-${edge.targetEventId}-${edge.explanation}`}
                >
                  <p className="compare-causal-path">
                    <AppLink
                      href={bookPath(
                        bookId,
                        edge.branchId,
                        edge.sourceEventId,
                      )}
                    >
                      《{eventTitle(source ?? null)}》
                    </AppLink>
                    <span aria-hidden="true">→</span>
                    <AppLink
                      href={bookPath(
                        bookId,
                        edge.branchId,
                        edge.targetEventId,
                      )}
                    >
                      《{eventTitle(target ?? null)}》
                    </AppLink>
                  </p>
                  <p>{edge.explanation}</p>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="compare-evidence__empty">未记录因果关系。</p>
        )}
      </section>
    </div>
  );
}

interface ComparisonSidePanelProps {
  bookId: string;
  graph: ComparisonGraph;
  eventById: Map<string, ChronicleEvent>;
  causalityByEventId: Map<string, ComparisonGraph["causality"]>;
  comparison: ReturnType<typeof compareBranches>;
  candidates: Branch[];
  side: SideName;
  branch: ComparisonSide;
  otherId: string;
  active: boolean;
  onSelectBranch: (side: SideName, branchId: string) => void;
}

function ComparisonSidePanel({
  bookId,
  graph,
  eventById,
  causalityByEventId,
  comparison,
  candidates,
  side,
  branch,
  otherId,
  active,
  onSelectBranch,
}: ComparisonSidePanelProps) {
  const { canWrite } = useSession();
  const sideName = side === "left" ? "左侧" : "右侧";
  const selectId = `compare-${side}-branch`;
  const headingId = `compare-${side}-heading`;
  const options = sideOptions(candidates, branch.branch, otherId);
  const hypotheses = activeHypotheses(branch);
  const selectedEvent =
    branch.events.at(-1) ??
    comparison.shared.at(-1) ??
    null;
  const headEvent =
    branch.branch.headEventId
      ? eventById.get(branch.branch.headEventId) ?? null
      : null;
  const destinationEventId =
    branch.branch.headEventId ??
    comparison.shared.at(-1)?.id ??
    null;

  return (
    <section
      className="compare-side"
      id={`compare-side-${side}`}
      data-side={side}
      data-active={active}
      aria-labelledby={headingId}
    >
      <header className="compare-side__header">
        <div className="compare-side__title">
          <p>{sideName}</p>
          <h2 id={headingId}>{branchLabel(branch.branch)}</h2>
        </div>

        <div className="compare-side__select">
          <label htmlFor={selectId}>选择{sideName}分支</label>
          <select
            className="select"
            id={selectId}
            value={branch.branch.id}
            onChange={(event) =>
              onSelectBranch(side, event.target.value)
            }
          >
            {options.map((candidate) => (
              <option value={candidate.id} key={candidate.id}>
                {branchLabel(candidate)}
              </option>
            ))}
          </select>
        </div>
      </header>

      <section
        className="compare-side__hypotheses"
        aria-labelledby={`compare-${side}-hypotheses`}
      >
        <h3 id={`compare-${side}-hypotheses`}>生效假设</h3>
        {hypotheses.length > 0 ? (
          <ol>
            {hypotheses.map((hypothesisBranch) => (
              <li key={hypothesisBranch.id}>
                <strong>{branchLabel(hypothesisBranch)}</strong>
                <p>
                  {hypothesisBranch.hypothesis.trim() ||
                    "当前分支没有附加假设说明。"}
                </p>
              </li>
            ))}
          </ol>
        ) : (
          <p className="compare-side__baseline">
            沿共享记录继续，没有附加推演假设。
          </p>
        )}
      </section>

      <div className="compare-side__history">
        <header className="compare-side__history-heading">
          <h3>比较起点之后</h3>
          <p>{branch.events.length} 个独有事件</p>
        </header>

        {branch.events.length > 0 ? (
          <ol className="compare-event-list">
            {branch.events.map((event, index) => (
              <li key={event.id}>
                <CompareEvent
                  bookId={bookId}
                  eventById={eventById}
                  causalityByEventId={causalityByEventId}
                  event={event}
                  position={
                    index === 0
                      ? "首个独有事件"
                      : `后续事件 ${index + 1}`
                  }
                  shared={false}
                  anchor={false}
                  side={side}
                />
              </li>
            ))}
          </ol>
        ) : (
          <div className="compare-side__empty">
            <p>尚未续写</p>
            <p>
              {canWrite
                ? "这一侧仍停在比较起点，可从正文续写或交给 Agent。"
                : "这一侧仍停留在比较起点，暂无更多分支记录。"}
            </p>
          </div>
        )}
      </div>

      <div className="compare-side__actions">
        <AppLink
          className="button button--primary"
          href={bookPath(
            bookId,
            branch.branch.id,
            destinationEventId,
          )}
        >
          {canWrite ? "继续这一侧" : "阅读这一侧"}
        </AppLink>
        <AppLink
          className="button button--secondary"
          href={graphPath(
            bookId,
            branch.branch.id,
            destinationEventId,
          )}
        >
          查看关系图
        </AppLink>
      </div>

      {canWrite && (
        <AgentHandoff
          key={branch.branch.id}
          bookId={bookId}
          bookTitle={graph.book.title.trim() || "未命名史书"}
          branch={branch.branch}
          revision={graph.book.revision}
          selectedEvent={selectedEvent}
          headEvent={headEvent}
        />
      )}
    </section>
  );
}

function CompareLoading() {
  return (
    <main className="compare-page" id="main-content">
      <p className="visually-hidden" role="status">
        正在读取分支比较。
      </p>
      <div className="compare-loading" aria-hidden="true">
        <span className="skeleton-line compare-loading__title" />
        <span className="skeleton-line compare-loading__intro" />
        <span className="skeleton-line compare-loading__shared" />
        <div className="compare-loading__sides">
          <span className="skeleton-line compare-loading__side" />
          <span className="skeleton-line compare-loading__side" />
        </div>
      </div>
    </main>
  );
}

export default function ComparePage({
  bookId,
  anchorId,
  leftId,
  rightId,
}: ComparePageProps) {
  const { canWrite } = useSession();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [requestKey, setRequestKey] = useState(0);
  const [state, setState] = useState<GraphState>({ status: "loading" });
  const [activeSide, setActiveSide] = useState<SideName>("left");

  const graph = state.status === "ready" ? state.data : null;
  const resolution = useMemo(
    () => (graph ? resolveComparison(graph, anchorId, leftId, rightId) : null),
    [graph, anchorId, leftId, rightId],
  );
  const comparisonGraph = resolution?.comparison?.graph ?? null;
  const eventById = useMemo(
    () =>
      new Map(
        comparisonGraph?.events.map((event) => [event.id, event]) ?? [],
      ),
    [comparisonGraph],
  );
  const causalityByEventId = useMemo(() => {
    const map = new Map<string, ComparisonGraph["causality"]>();
    if (!comparisonGraph) {
      return map;
    }
    for (const edge of comparisonGraph.causality) {
      const sourceList = map.get(edge.sourceEventId);
      if (sourceList) {
        sourceList.push(edge);
      } else {
        map.set(edge.sourceEventId, [edge]);
      }
      if (edge.targetEventId !== edge.sourceEventId) {
        const targetList = map.get(edge.targetEventId);
        if (targetList) {
          targetList.push(edge);
        } else {
          map.set(edge.targetEventId, [edge]);
        }
      }
    }
    return map;
  }, [comparisonGraph]);
  const bookTitle =
    graph?.book.title.trim() ||
    (graph ? "未命名史书" : "分支比较");

  useDocumentTitle(`${bookTitle} · 分支比较 · regyre`);

  useEffect(() => {
    if (state.status !== "loading") {
      headingRef.current?.focus();
    }
  }, [state.status]);

  useEffect(() => {
    void requestKey;
    const controller = new AbortController();
    setState({ status: "loading" });

    fetchGraph(bookId, controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) {
          setState({ status: "ready", data });
        }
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
    };
  }, [bookId, requestKey]);

  function selectBranch(side: SideName, branchId: string): void {
    const nextLeftId = side === "left" ? branchId : leftId;
    const nextRightId = side === "right" ? branchId : rightId;

    setActiveSide(side);
    navigate(
      comparePath(
        bookId,
        anchorId,
        nextLeftId,
        nextRightId,
      ),
      { scroll: false },
    );
  }

  if (state.status === "loading") {
    return <CompareLoading />;
  }

  if (state.status === "error") {
    return (
      <main className="compare-page" id="main-content">
        <section className="state-panel state-panel--error" role="alert">
          <h1 ref={headingRef} tabIndex={-1}>
            无法读取分支比较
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
            <AppLink className="button button--secondary" href="/">
              返回书架
            </AppLink>
          </div>
        </section>
      </main>
    );
  }

  const data = state.data;
  const anchorEvent =
    data.events.find((event) => event.id === anchorId) ?? null;
  const [firstCandidate, secondCandidate] = resolution?.candidates ?? [];
  const recoveredCompareHref =
    firstCandidate && secondCandidate
      ? comparePath(
          bookId,
          anchorId,
          firstCandidate.id,
          secondCandidate.id,
        )
      : null;
  const graphHref = graphPath(
    bookId,
    firstCandidate?.id ?? null,
    anchorId,
  );

  if (!resolution || resolution.insufficient) {
    return (
      <main className="compare-page" id="main-content">
        <section className="state-panel state-panel--empty">
          <h1 ref={headingRef} tabIndex={-1}>
            还没有第二条后续
          </h1>
          <p>
            {anchorEvent
              ? `《${eventTitle(anchorEvent)}》之后目前只有一个可比分支。`
              : anchorId.trim()
                ? `起点 ${anchorId} 之后目前只有一个可比分支。`
                : "当前地址缺少有效的比较起点。"}
          </p>
          <p className="state-panel__hint">
            {canWrite
              ? "先到起点创建另一条分支，再回到这里比较两侧。"
              : "这条记录之后还没有可比较的第二条分支。"}
          </p>
          <div className="state-panel__actions">
            <AppLink
              className="button button--primary"
              href={bookPath(
                bookId,
                firstCandidate?.id ?? anchorEvent?.branchId ?? null,
                anchorId,
              )}
            >
              {canWrite ? "到起点创建分支" : "回到起点"}
            </AppLink>
            <AppLink
              className="button button--secondary"
              href={graphHref}
            >
              打开关系图
            </AppLink>
          </div>
        </section>
      </main>
    );
  }

  if (resolution.error || !resolution.comparison) {
    return (
      <main className="compare-page" id="main-content">
        <section className="state-panel state-panel--error" role="alert">
          <h1 ref={headingRef} tabIndex={-1}>
            无法打开这个比较
          </h1>
          <p>{resolution.error ?? "比较链接中的分支无效。"}</p>
          <p className="state-panel__hint">
            链接必须使用同一部史书、同一比较起点和两条不同分支。
          </p>
          <div className="state-panel__actions">
            {recoveredCompareHref && (
              <AppLink
                className="button button--primary"
                href={recoveredCompareHref}
              >
                打开可用比较
              </AppLink>
            )}
            <AppLink
              className="button button--secondary"
              href={graphHref}
            >
              打开关系图
            </AppLink>
            <AppLink className="button button--quiet" href="/">
              返回书架
            </AppLink>
          </div>
        </section>
      </main>
    );
  }

  const comparison = resolution.comparison;
  const leftOptions = sideOptions(
    resolution.candidates,
    comparison.left.branch,
    comparison.right.branch.id,
  );
  const rightOptions = sideOptions(
    resolution.candidates,
    comparison.right.branch,
    comparison.left.branch.id,
  );
  const leftTabLabel =
    leftOptions.find(
      (branch) => branch.id === comparison.left.branch.id,
    ) ?? comparison.left.branch;
  const rightTabLabel =
    rightOptions.find(
      (branch) => branch.id === comparison.right.branch.id,
    ) ?? comparison.right.branch;
  return (
    <main className="compare-page" id="main-content">
      <header className="compare-hero">
        <div className="compare-hero__copy">
          <p className="compare-hero__context">同一分叉，两条后续</p>
          <h1 ref={headingRef} tabIndex={-1}>
            {data.book.title.trim() || "未命名史书"}
          </h1>
          <p>
            从《{eventTitle(anchorEvent)}》开始对照两条分支。共享前史只显示一次，分支选择记录在当前链接中。
          </p>
        </div>
        <div className="compare-hero__actions">
          <AppLink
            className="button button--secondary"
            href={graphPath(
              bookId,
              comparison.left.branch.id,
              anchorId,
            )}
          >
            返回关系图
          </AppLink>
          <AppLink className="button button--quiet" href={bookPath(bookId)}>
            返回正文
          </AppLink>
        </div>
      </header>

      <section
        className="compare-shared"
        aria-labelledby="compare-shared-title"
      >
        <header className="compare-shared__header">
          <div>
            <p>比较起点</p>
            <h2 id="compare-shared-title">
              《{eventTitle(anchorEvent)}》
            </h2>
          </div>
          <p>
            {comparison.shared.length} 个共享事件，仅在上方显示一次。
          </p>
        </header>

        <ol className="compare-shared__events">
          {comparison.shared.map((event, index) => (
            <li key={event.id}>
              <CompareEvent
                bookId={bookId}
                eventById={eventById}
                causalityByEventId={causalityByEventId}
                event={event}
                position={`共享事件 ${index + 1}`}
                shared
                anchor={event.id === anchorId}
              />
            </li>
          ))}
        </ol>
      </section>

      {/* biome-ignore lint/a11y/useSemanticElements: flex tab strip preserves layout */}
      <div
        className="compare-side-tabs"
        role="group"
        aria-label="选择比较的一侧"
      >
        <button
          type="button"
          aria-pressed={activeSide === "left"}
          aria-controls="compare-side-left"
          onClick={() => setActiveSide("left")}
        >
          <span>左侧</span>
          <strong>{branchLabel(leftTabLabel)}</strong>
        </button>
        <button
          type="button"
          aria-pressed={activeSide === "right"}
          aria-controls="compare-side-right"
          onClick={() => setActiveSide("right")}
        >
          <span>右侧</span>
          <strong>{branchLabel(rightTabLabel)}</strong>
        </button>
      </div>

      <div className="compare-sides">
        <ComparisonSidePanel
          bookId={bookId}
          graph={comparison.graph}
          eventById={eventById}
          causalityByEventId={causalityByEventId}
          comparison={comparison}
          candidates={resolution.candidates}
          side="left"
          branch={comparison.left}
          otherId={comparison.right.branch.id}
          active={activeSide === "left"}
          onSelectBranch={selectBranch}
        />
        <ComparisonSidePanel
          bookId={bookId}
          graph={comparison.graph}
          eventById={eventById}
          causalityByEventId={causalityByEventId}
          comparison={comparison}
          candidates={resolution.candidates}
          side="right"
          branch={comparison.right}
          otherId={comparison.left.branch.id}
          active={activeSide === "right"}
          onSelectBranch={selectBranch}
        />
      </div>
    </main>
  );
}
