import {
  type FormEvent,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import EventComposer from "./EventComposer";
import {
  appendEvent,
  appendEvents,
  fetchBook,
  fetchBranch,
  fetchBranches,
  forkBranch,
  getRequestErrorMessage,
  type AppendEventsInput,
  type AppendEventsResult,
  type BookDetail,
  type Branch,
  type BranchDetail,
  type ChronicleEvent,
  type CausalEdge,
  type ForkInput,
} from "./books";
import {
  AppLink,
  bookPath,
  navigate,
  saveLastLocation,
  useDocumentTitle,
} from "./routing";

interface ReaderPageProps {
  bookId: string;
  branchParam: string | null;
  eventParam: string | null;
}

type BookState =
  | { status: "loading" }
  | { status: "ready"; book: BookDetail; branches: Branch[] }
  | { status: "error"; message: string };

type BranchState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ready"; detail: BranchDetail }
  | { status: "error"; message: string };

interface ForkFieldErrors {
  name?: string;
  hypothesis?: string;
}

interface ForkFormProps {
  bookId: string;
  parentBranchId: string;
  event: ChronicleEvent;
  formId: string;
  onFork: (input: ForkInput) => Promise<void>;
  onCancel: () => void;
}

function safeHttpUrl(value: string | undefined): string | null {
  if (!value) {
    return null;
  }

  try {
    const url = new URL(value.trim());

    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return null;
    }

    return url.toString();
  } catch (error) {
    if (error instanceof TypeError) {
      return null;
    }

    throw error;
  }
}

function branchLabel(branch: Branch): string {
  const name = branch.name.trim() || "未命名分支";
  return branch.baseline ? `${name}（基线）` : `${name}（推演）`;
}

function eventTitle(event: ChronicleEvent): string {
  return event.title.trim() || "未命名事件";
}

function eventKindLabel(kind: string, baselineBranch: boolean): string {
  if (kind === "baseline") {
    return baselineBranch ? "基线记录" : "共享基线";
  }

  if (kind === "speculation") {
    return "分叉推测";
  }

  return "推演记录";
}

function branchLineage(
  branches: Branch[],
  currentBranch: Branch | undefined,
): Branch[] {
  if (!currentBranch) {
    return [];
  }

  const branchesById = new Map(
    branches.map((branch) => [branch.id, branch]),
  );
  const lineage: Branch[] = [];
  const visited = new Set<string>();
  let cursor: Branch | undefined = currentBranch;

  while (cursor && !visited.has(cursor.id)) {
    lineage.push(cursor);
    visited.add(cursor.id);
    cursor = cursor.parentBranchId
      ? branchesById.get(cursor.parentBranchId)
      : undefined;
  }

  return lineage;
}

function mergeCausality(
  current: CausalEdge[],
  next: CausalEdge[],
): CausalEdge[] {
  const edges = new Map<string, CausalEdge>();

  for (const edge of [...current, ...next]) {
    edges.set(
      `${edge.sourceEventId}\u0000${edge.targetEventId}\u0000${edge.explanation}`,
      edge,
    );
  }

  return [...edges.values()];
}

function ForkForm({
  bookId,
  parentBranchId,
  event,
  formId,
  onFork,
  onCancel,
}: ForkFormProps) {
  const baseId = useId();
  const submitRef = useRef(false);
  const [name, setName] = useState("");
  const [hypothesis, setHypothesis] = useState("");
  const [errors, setErrors] = useState<ForkFieldErrors>({});
  const [requestError, setRequestError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const nameId = `${baseId}-name`;
  const hypothesisId = `${baseId}-hypothesis`;
  const nameErrorId = `${baseId}-name-error`;
  const hypothesisErrorId = `${baseId}-hypothesis-error`;
  const title = eventTitle(event);

  async function handleSubmit(
    submitEvent: FormEvent<HTMLFormElement>,
  ): Promise<void> {
    submitEvent.preventDefault();

    if (submitRef.current) {
      return;
    }

    const nextErrors: ForkFieldErrors = {};

    if (!name.trim()) {
      nextErrors.name = "请填写分支名称。";
    }

    if (!hypothesis.trim()) {
      nextErrors.hypothesis = "请填写改变的条件。";
    }

    setErrors(nextErrors);
    setRequestError(null);

    if (nextErrors.name || nextErrors.hypothesis) {
      return;
    }

    submitRef.current = true;
    setSubmitting(true);

    try {
      await onFork({
        eventId: event.id,
        name: name.trim(),
        hypothesis: hypothesis.trim(),
      });
    } catch (error) {
      setRequestError(getRequestErrorMessage(error));
    } finally {
      submitRef.current = false;
      setSubmitting(false);
    }
  }

  return (
    <section
      className="fork-form"
      id={formId}
      aria-labelledby={`${formId}-title`}
    >
      <header className="fork-form__header">
        <h4 id={`${formId}-title`}>从《{title}》分叉</h4>
        <p>
          分叉点{" "}
          <AppLink
            href={bookPath(bookId, parentBranchId, event.id)}
            aria-label={`打开分叉点《${title}》`}
          >
            《{title}》
          </AppLink>{" "}
          <code>{event.id}</code>
        </p>
      </header>

      <form
        className="fork-form__fields"
        onSubmit={handleSubmit}
        aria-labelledby={`${formId}-title`}
        aria-busy={submitting}
        noValidate
      >
        <div className="field">
          <label htmlFor={nameId}>分支名称</label>
          <input
            className="input"
            id={nameId}
            name="fork-name"
            value={name}
            onChange={(changeEvent) => {
              setName(changeEvent.target.value);
              setErrors((current) => ({
                ...current,
                name: undefined,
              }));
              setRequestError(null);
            }}
            aria-invalid={Boolean(errors.name)}
            aria-describedby={errors.name ? nameErrorId : undefined}
            autoComplete="off"
            autoFocus
            disabled={submitting}
          />
          {errors.name && (
            <p className="field-error" id={nameErrorId}>
              {errors.name}
            </p>
          )}
        </div>

        <div className="field">
          <label htmlFor={hypothesisId}>分叉假设</label>
          <textarea
            className="textarea textarea--short"
            id={hypothesisId}
            name="fork-hypothesis"
            value={hypothesis}
            onChange={(changeEvent) => {
              setHypothesis(changeEvent.target.value);
              setErrors((current) => ({
                ...current,
                hypothesis: undefined,
              }));
              setRequestError(null);
            }}
            aria-invalid={Boolean(errors.hypothesis)}
            aria-describedby={
              errors.hypothesis ? hypothesisErrorId : undefined
            }
            placeholder="例如：如果这一版推迟扩展接口会怎样"
            rows={4}
            disabled={submitting}
          />
          {errors.hypothesis && (
            <p className="field-error" id={hypothesisErrorId}>
              {errors.hypothesis}
            </p>
          )}
        </div>

        {requestError && (
          <p className="status-message status-message--error" role="alert">
            {requestError}
          </p>
        )}

        <div className="fork-form__actions">
          <button
            className="button button--primary"
            type="submit"
            disabled={submitting}
          >
            {submitting ? "正在创建…" : "创建分支"}
          </button>
          <button
            className="button button--quiet"
            type="button"
            onClick={onCancel}
            disabled={submitting}
          >
            取消分叉
          </button>
        </div>
      </form>
    </section>
  );
}

function ReaderSkeleton() {
  return (
    <main className="page page--reader" id="main-content">
      <p className="visually-hidden" role="status">
        正在打开史书。
      </p>
      <div className="reader-skeleton" aria-hidden="true">
        <span className="skeleton-line skeleton-line--reader-title" />
        <span className="skeleton-line skeleton-line--reader-copy" />
        <span className="skeleton-line skeleton-line--reader-copy-short" />
      </div>
      <div className="reader-layout">
        <div className="chronicle-skeleton" aria-hidden="true">
          {[0, 1].map((item) => (
            <div className="event-skeleton" key={item}>
              <span className="skeleton-line skeleton-line--event-title" />
              <span className="skeleton-line" />
              <span className="skeleton-line" />
              <span className="skeleton-line skeleton-line--event-copy-short" />
            </div>
          ))}
        </div>
        <div className="composer-skeleton" aria-hidden="true">
          <span className="skeleton-line skeleton-line--event-title" />
          <span className="skeleton-line skeleton-line--control" />
          <span className="skeleton-line skeleton-line--control" />
          <span className="skeleton-line skeleton-line--control" />
        </div>
      </div>
    </main>
  );
}

export default function ReaderPage({
  bookId,
  branchParam,
  eventParam,
}: ReaderPageProps) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [bookRequestKey, setBookRequestKey] = useState(0);
  const [branchRequestKey, setBranchRequestKey] = useState(0);
  const [bookState, setBookState] = useState<BookState>({ status: "loading" });
  const [branchState, setBranchState] = useState<BranchState>({
    status: "idle",
  });
  const [notice, setNotice] = useState<string | null>(null);
  const [copyMessage, setCopyMessage] = useState<string | null>(null);
  const [forkEventId, setForkEventId] = useState<string | null>(null);

  const readyBook = bookState.status === "ready" ? bookState.book : null;
  const branches = bookState.status === "ready" ? bookState.branches : [];
  const requestedBranch = branchParam
    ? branches.find((branch) => branch.id === branchParam)
    : undefined;
  const fallbackBranch = readyBook
    ? branches.find((branch) => branch.id === readyBook.baselineBranchId) ??
      branches.find((branch) => branch.baseline) ??
      branches[0]
    : undefined;
  const effectiveBranch = requestedBranch ?? fallbackBranch;
  const effectiveBranchId = effectiveBranch?.id ?? null;
  const loadedBranch =
    branchState.status === "ready" ? branchState.detail : null;
  const readyBranch =
    loadedBranch && loadedBranch.branch.id === effectiveBranchId
      ? loadedBranch
      : null;
  const selectedEventId = readyBranch
    ? (eventParam &&
        readyBranch.events.some((event) => event.id === eventParam)
        ? eventParam
        : readyBranch.branch.headEventId ??
          readyBranch.events.at(-1)?.id ??
          null)
    : eventParam;

  const currentBranch =
    readyBranch?.branch ?? requestedBranch ?? fallbackBranch;
  const lineage = branchLineage(branches, currentBranch);
  const currentHypothesis = currentBranch?.hypothesis.trim() ?? "";
  const ancestorHypotheses = lineage.slice(1).filter(
    (branch) => branch.hypothesis.trim(),
  );
  const branchById = new Map(
    branches.map((branch) => [branch.id, branch]),
  );
  const eventById = new Map(
    readyBranch?.events.map((event) => [event.id, event]) ?? [],
  );

  const bookTitle =
    readyBook?.title.trim() || (readyBook ? "未命名史书" : "正在打开史书");

  useDocumentTitle(`${bookTitle} · regyre`);

  useEffect(() => {
    if (bookState.status !== "loading") {
      headingRef.current?.focus();
    }
  }, [bookState.status]);

  useEffect(() => {
    const controller = new AbortController();
    setBookState({ status: "loading" });
    setBranchState({ status: "idle" });
    setNotice(null);
    setForkEventId(null);

    Promise.all([
      fetchBook(bookId, controller.signal),
      fetchBranches(bookId, controller.signal),
    ])
      .then(([book, nextBranches]) => {
        if (nextBranches.length === 0) {
          throw new Error("这部史书没有可读取的分支。");
        }

        const branch =
          (branchParam
            ? nextBranches.find((item) => item.id === branchParam)
            : undefined) ??
          nextBranches.find((item) => item.id === book.baselineBranchId) ??
          nextBranches.find((item) => item.baseline) ??
          nextBranches[0];

        if (!branch) {
          throw new Error("这部史书没有可读取的分支。");
        }

        setBookState({
          status: "ready",
          book,
          branches: nextBranches,
        });

        if (branchParam !== branch.id) {
          if (branchParam) {
            setNotice("链接中的分支不存在，已打开基线分支。");
          }

          navigate(bookPath(bookId, branch.id, eventParam), {
            replace: true,
          });
        }
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) {
          return;
        }

        setBookState({
          status: "error",
          message: getRequestErrorMessage(error),
        });
      });

    return () => {
      controller.abort();
    };
  }, [bookId, bookRequestKey]);

  useEffect(() => {
    if (bookState.status !== "ready" || !branchParam) {
      return;
    }

    if (bookState.branches.some((branch) => branch.id === branchParam)) {
      return;
    }

    const baseline =
      bookState.branches.find(
        (branch) => branch.id === bookState.book.baselineBranchId,
      ) ??
      bookState.branches.find((branch) => branch.baseline) ??
      bookState.branches[0];

    if (!baseline) {
      return;
    }

    setNotice("链接中的分支不存在，已打开基线分支。");
    navigate(bookPath(bookId, baseline.id, eventParam), {
      replace: true,
    });
  }, [bookState, branchParam, eventParam, bookId]);

  useEffect(() => {
    if (!effectiveBranchId) {
      return;
    }

    if (branchParam && !requestedBranch) {
      return;
    }

    const controller = new AbortController();
    setBranchState({ status: "loading" });
    setForkEventId(null);

    fetchBranch(bookId, effectiveBranchId, controller.signal)
      .then((detail) => {
        if (detail.branch.id !== effectiveBranchId) {
          return;
        }

        setBranchState({ status: "ready", detail });
        setBookState((current) => {
          if (current.status !== "ready") {
            return current;
          }

          return {
            ...current,
            branches: current.branches.map((branch) =>
              branch.id === detail.branch.id ? detail.branch : branch,
            ),
          };
        });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) {
          return;
        }

        setBranchState({
          status: "error",
          message: getRequestErrorMessage(error),
        });
      });

    return () => {
      controller.abort();
    };
  }, [bookId, effectiveBranchId, branchRequestKey]);

  useEffect(() => {
    if (branchState.status !== "ready") {
      return;
    }

    const detail = branchState.detail;

    if (detail.branch.id !== effectiveBranchId) {
      return;
    }

    const eventExists =
      eventParam !== null &&
      detail.events.some((event) => event.id === eventParam);
    const targetEventId = eventExists
      ? eventParam
      : detail.branch.headEventId ?? detail.events.at(-1)?.id ?? null;

    if (eventParam && !eventExists) {
      setNotice("链接中的事件不在当前分支中，已定位到当前末尾。");
    }

    saveLastLocation(bookId, detail.branch.id, targetEventId);

    if (eventParam !== targetEventId) {
      navigate(bookPath(bookId, detail.branch.id, targetEventId), {
        replace: true,
      });
    }
  }, [bookId, branchState, effectiveBranchId, eventParam]);

  useEffect(() => {
    if (
      !eventParam ||
      !readyBranch ||
      !readyBranch.events.some((event) => event.id === eventParam)
    ) {
      return;
    }

    const frame = window.requestAnimationFrame(() => {
      document
        .getElementById(`event-${eventParam}`)
        ?.scrollIntoView({ block: "start" });
    });

    return () => {
      window.cancelAnimationFrame(frame);
    };
  }, [eventParam, readyBranch]);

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

  function handleBranchChange(nextBranchId: string): void {
    setNotice(null);
    setForkEventId(null);
    navigate(bookPath(bookId, nextBranchId));
  }

  async function copyEventLink(eventId: string | null): Promise<void> {
    if (!readyBranch) {
      return;
    }

    const url = new URL(
      bookPath(bookId, readyBranch.branch.id, eventId),
      window.location.origin,
    ).toString();

    try {
      await navigator.clipboard.writeText(url);
      setCopyMessage("链接已复制。");
    } catch (error) {
      if (error instanceof DOMException || error instanceof TypeError) {
        setCopyMessage("复制失败。请从地址栏复制当前链接。");
        return;
      }

      throw error;
    }
  }

  function updateBranchMetadata(detail: BranchDetail): void {
    setBookState((current) => {
      if (current.status !== "ready") {
        return current;
      }

      return {
        ...current,
        branches: current.branches.map((branch) =>
          branch.id === detail.branch.id ? detail.branch : branch,
        ),
      };
    });
  }

  async function reloadCurrentBranch(): Promise<void> {
    if (!readyBranch) {
      throw new Error("当前分支尚未读取完成。");
    }

    const detail = await fetchBranch(bookId, readyBranch.branch.id);
    const targetEventId =
      detail.branch.headEventId ?? detail.events.at(-1)?.id ?? null;

    setBranchState({ status: "ready", detail });
    updateBranchMetadata(detail);
    saveLastLocation(bookId, detail.branch.id, targetEventId);
    navigate(bookPath(bookId, detail.branch.id, targetEventId), {
      replace: true,
    });
  }

  async function appendToCurrentBranch(
    input: AppendEventsInput,
  ): Promise<AppendEventsResult> {
    if (!readyBranch) {
      throw new Error("当前分支尚未读取完成。");
    }

    let result: AppendEventsResult;

    if (input.events.length === 1 && input.causality.length === 0) {
      const [event] = input.events;

      if (!event) {
        throw new Error("续写请求缺少事件。");
      }

      const legacyResult = await appendEvent(bookId, readyBranch.branch.id, {
        operationId: input.operationId,
        expectedHeadId: input.expectedHeadId,
        event: {
          title: event.title,
          body: event.body,
          displayTime: event.displayTime,
          sources: event.sources,
        },
      });
      result = {
        events: [legacyResult.event],
        eventIds: { [event.key]: legacyResult.event.id },
        headEventId: legacyResult.headEventId,
        causality: [],
      };
    } else {
      result = await appendEvents(bookId, readyBranch.branch.id, input);
    }

    const nextEvents = [...readyBranch.events];

    for (const event of result.events) {
      if (!nextEvents.some((item) => item.id === event.id)) {
        nextEvents.push(event);
      }
    }

    const nextDetail: BranchDetail = {
      branch: {
        ...readyBranch.branch,
        headEventId: result.headEventId,
      },
      events: nextEvents,
      causality: mergeCausality(
        readyBranch.causality,
        result.causality,
      ),
    };
    const targetEventId =
      result.headEventId ??
      result.events.at(-1)?.id ??
      readyBranch.branch.headEventId;

    setBranchState({ status: "ready", detail: nextDetail });
    updateBranchMetadata(nextDetail);
    saveLastLocation(bookId, nextDetail.branch.id, targetEventId);
    navigate(bookPath(bookId, nextDetail.branch.id, targetEventId));

    return result;
  }

  async function createBranch(input: ForkInput): Promise<void> {
    if (!readyBranch) {
      throw new Error("当前分支尚未读取完成。");
    }

    const branch = await forkBranch(
      bookId,
      readyBranch.branch.id,
      input,
    );

    setBookState((current) => {
      if (current.status !== "ready") {
        return current;
      }

      const branchExists = current.branches.some(
        (item) => item.id === branch.id,
      );

      return {
        ...current,
        branches: branchExists
          ? current.branches.map((item) =>
              item.id === branch.id ? branch : item,
            )
          : [...current.branches, branch],
      };
    });
    setForkEventId(null);
    setNotice(
      `已创建分支“${branch.name.trim() || "未命名分支"}”并切换过去。`,
    );
    navigate(
      bookPath(bookId, branch.id, branch.headEventId ?? input.eventId),
    );
  }

  if (bookState.status === "loading") {
    return <ReaderSkeleton />;
  }

  if (bookState.status === "error") {
    return (
      <main className="page page--reader" id="main-content">
        <section className="state-panel state-panel--error" role="alert">
          <h1 ref={headingRef} tabIndex={-1}>
            无法打开史书
          </h1>
          <p>{bookState.message}</p>
          <p className="state-panel__hint">
            深链可能已失效，或本地服务与数据库尚未就绪。
          </p>
          <div className="state-panel__actions">
            <button
              className="button button--danger"
              type="button"
              onClick={() => setBookRequestKey((value) => value + 1)}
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

  const book = bookState.book;
  const description = book.description.trim() || "暂无介绍。";

  return (
    <main className="page page--reader" id="main-content">
      <header className="reader-hero">
        <div className="reader-hero__copy">
          <h1 id="reader-title" ref={headingRef} tabIndex={-1}>
            {bookTitle}
          </h1>
          <p>{description}</p>
        </div>

        <div className="reader-controls" role="group" aria-label="阅读控制">
          <div className="branch-control">
            <label htmlFor="branch-select">分支</label>
            <select
              className="select"
              id="branch-select"
              name="branch"
              value={currentBranch?.id ?? ""}
              onChange={(event) => handleBranchChange(event.target.value)}
            >
              {branches.map((branch) => (
                <option value={branch.id} key={branch.id}>
                  {branchLabel(branch)}
                </option>
              ))}
            </select>
          </div>
          <button
            className="button button--secondary"
            type="button"
            onClick={() => copyEventLink(selectedEventId)}
            disabled={!readyBranch}
          >
            复制当前页链接
          </button>
        </div>
      </header>

      {notice && (
        <div className="notice" role="status">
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
        <p className="copy-status" role="status">
          {copyMessage}
        </p>
      )}

      {currentBranch && (
        <section
          className={`branch-context ${
            currentBranch.baseline
              ? "branch-context--baseline"
              : "branch-context--speculation"
          }`}
          aria-labelledby="branch-context-title"
        >
          <div className="branch-context__identity">
            <p className="branch-context__label">
              {currentBranch.baseline ? "当前基线" : "当前推演"}
            </p>
            <h2 id="branch-context-title">
              {currentBranch.name.trim() || "未命名分支"}
            </h2>
          </div>

          {currentHypothesis ? (
            <div className="branch-context__hypothesis">
              <h3>当前假设</h3>
              <p>{currentHypothesis}</p>
            </div>
          ) : (
            <p className="branch-context__baseline-copy">
              沿已记录事件继续阅读和续写。
            </p>
          )}

          {ancestorHypotheses.length > 0 && (
            <details className="ancestor-hypotheses">
              <summary>祖先假设（{ancestorHypotheses.length}）</summary>
              <ol>
                {ancestorHypotheses.map((branch) => {
                  const parent = branch.parentBranchId
                    ? branchById.get(branch.parentBranchId)
                    : undefined;
                  const forkEvent = branch.forkEventId
                    ? eventById.get(branch.forkEventId)
                    : undefined;
                  const context =
                    forkEvent?.title.trim() ||
                    parent?.name.trim() ||
                    "分叉点";

                  return (
                    <li key={branch.id}>
                      <strong>{branch.name.trim() || "未命名分支"}</strong>
                      <span>在《{context}》处</span>
                      <p>{branch.hypothesis.trim()}</p>
                    </li>
                  );
                })}
              </ol>
            </details>
          )}
        </section>
      )}

      <div className="reader-layout">
        <section className="chronicle" aria-labelledby="chronicle-title">
          <header className="chronicle__header">
            <div>
              <h2 id="chronicle-title">正文</h2>
              <p>
                {currentBranch
                  ? branchLabel(currentBranch)
                  : "正在读取分支"}
              </p>
            </div>
            {readyBranch && (
              <p className="chronicle__count">
                {readyBranch.events.length} 个事件
              </p>
            )}
          </header>

          {branchState.status === "loading" && (
            <div className="branch-loading" role="status">
              <span className="skeleton-line skeleton-line--event-title" />
              <span className="skeleton-line" />
              <span className="skeleton-line" />
              <span className="skeleton-line skeleton-line--event-copy-short" />
              <span className="visually-hidden">正在读取分支正文。</span>
            </div>
          )}

          {branchState.status === "error" && (
            <section className="state-panel state-panel--error" role="alert">
              <h2>无法读取分支正文</h2>
              <p>{branchState.message}</p>
              <button
                className="button button--danger"
                type="button"
                onClick={() => setBranchRequestKey((value) => value + 1)}
              >
                重新读取
              </button>
            </section>
          )}

          {readyBranch && readyBranch.events.length === 0 && (
            <section className="empty-chronicle" aria-labelledby="empty-event">
              <h2 id="empty-event">基线还没有事件</h2>
              <p>在续写表单中写下第一条有来源的记录。</p>
            </section>
          )}

          {readyBranch && readyBranch.events.length > 0 && (
            <ol className="event-list">
              {readyBranch.events.map((event) => {
                const isSelected = event.id === selectedEventId;
                const title = eventTitle(event);
                const isSpeculation = event.kind === "speculation";
                const forkFormId = `fork-${event.id}`;
                const forkHypothesis =
                  readyBranch.branch.forkEventId === event.id
                    ? readyBranch.branch.hypothesis.trim()
                    : "";
                const relatedCausality = readyBranch.causality.filter(
                  (edge) =>
                    edge.sourceEventId === event.id ||
                    edge.targetEventId === event.id,
                );
                const eventClasses = [
                  "event-item",
                  isSelected ? "event-item--selected" : "",
                  isSpeculation
                    ? "event-item--speculation"
                    : "event-item--baseline",
                ]
                  .filter(Boolean)
                  .join(" ");

                return (
                  <li
                    className={eventClasses}
                    id={`event-${event.id}`}
                    key={event.id}
                  >
                    <article>
                      <header className="event-heading">
                        <div className="event-heading__main">
                          <p
                            className={`event-kind ${
                              isSpeculation
                                ? "event-kind--speculation"
                                : "event-kind--baseline"
                            }`}
                          >
                            {eventKindLabel(
                              event.kind,
                              readyBranch.branch.baseline,
                            )}
                          </p>
                          <h3>
                            <AppLink
                              className="event-title-link"
                              href={bookPath(
                                bookId,
                                readyBranch.branch.id,
                                event.id,
                              )}
                              aria-current={
                                isSelected ? "location" : undefined
                              }
                            >
                              {title}
                            </AppLink>
                          </h3>
                        </div>
                        {event.displayTime?.trim() && (
                          <span className="event-time">
                            {event.displayTime.trim()}
                          </span>
                        )}
                      </header>

                      <p className="event-body">{event.body}</p>

                      {forkHypothesis && (
                        <section
                          className="event-hypothesis"
                          aria-labelledby={`fork-hypothesis-${event.id}`}
                        >
                          <h4 id={`fork-hypothesis-${event.id}`}>分叉假设</h4>
                          <p>{forkHypothesis}</p>
                        </section>
                      )}

                      {relatedCausality.length > 0 && (
                        <section
                          className="event-causality"
                          aria-label={`《${title}》的因果关系`}
                        >
                          <h4>因果关系</h4>
                          <ul>
                            {relatedCausality.map((edge) => {
                              const source = eventById.get(
                                edge.sourceEventId,
                              );
                              const target = eventById.get(
                                edge.targetEventId,
                              );

                              return (
                                <li
                                  key={`${edge.sourceEventId}-${edge.targetEventId}-${edge.explanation}`}
                                >
                                  <p className="causal-path">
                                    {source ? (
                                      <AppLink
                                        href={bookPath(
                                          bookId,
                                          readyBranch.branch.id,
                                          source.id,
                                        )}
                                      >
                                        《{eventTitle(source)}》
                                      </AppLink>
                                    ) : (
                                      <span>{edge.sourceEventId}</span>
                                    )}
                                    <span aria-hidden="true">→</span>
                                    {target ? (
                                      <AppLink
                                        href={bookPath(
                                          bookId,
                                          readyBranch.branch.id,
                                          target.id,
                                        )}
                                      >
                                        《{eventTitle(target)}》
                                      </AppLink>
                                    ) : (
                                      <span>{edge.targetEventId}</span>
                                    )}
                                  </p>
                                  <p>{edge.explanation}</p>
                                </li>
                              );
                            })}
                          </ul>
                        </section>
                      )}

                      <footer className="event-footer">
                        <div>
                          {event.sources.length > 0 ? (
                            <ul
                              className="source-list"
                              aria-label={`《${title}》的资料来源`}
                            >
                              {event.sources.map((source, sourceIndex) => {
                                const href = safeHttpUrl(source.url);
                                const label =
                                  source.label.trim() || "未命名来源";

                                return (
                                  <li
                                    className="source-item"
                                    key={`${event.id}-${sourceIndex}`}
                                  >
                                    <span>{label}</span>
                                    {href && (
                                      <a
                                        className="source-link"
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
                            <p className="source-empty">未附来源</p>
                          )}
                        </div>
                        <div className="event-actions">
                          <button
                            className="text-button"
                            type="button"
                            onClick={() => copyEventLink(event.id)}
                            aria-label={`复制《${title}》链接`}
                          >
                            复制链接
                          </button>
                          <button
                            className="text-button"
                            type="button"
                            onClick={() =>
                              setForkEventId((current) =>
                                current === event.id ? null : event.id,
                              )
                            }
                            aria-label={`从《${title}》分叉`}
                            aria-expanded={forkEventId === event.id}
                            aria-controls={
                              forkEventId === event.id
                                ? forkFormId
                                : undefined
                            }
                          >
                            从此事件分叉
                          </button>
                        </div>
                      </footer>

                      {forkEventId === event.id && (
                        <ForkForm
                          bookId={bookId}
                          parentBranchId={readyBranch.branch.id}
                          event={event}
                          formId={forkFormId}
                          onFork={createBranch}
                          onCancel={() => setForkEventId(null)}
                        />
                      )}
                    </article>
                  </li>
                );
              })}
            </ol>
          )}
        </section>

        <aside className="reader-aside">
          {readyBranch ? (
            <EventComposer
              key={readyBranch.branch.id}
              branch={readyBranch.branch}
              visibleEvents={readyBranch.events}
              expectedHeadId={readyBranch.branch.headEventId}
              onAppend={appendToCurrentBranch}
              onReloadHead={reloadCurrentBranch}
            />
          ) : (
            <div className="composer-placeholder">
              <p>分支正文读取后即可继续写。</p>
            </div>
          )}
        </aside>
      </div>
    </main>
  );
}
