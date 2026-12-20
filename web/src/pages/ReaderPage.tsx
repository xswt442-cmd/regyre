import {
  useEffect,
  useRef,
  useState,
} from "react";
import AgentHandoff from "../components/AgentHandoff";
import BookMaintenance from "../components/BookMaintenance";
import EventEditForm from "../components/EventEditForm";
import EventComposer from "../components/EventComposer";
import ForkForm from "../components/ForkForm";
import { comparisonPair } from "../lib/comparison";
import {
  ApiError,
  appendEvent,
  appendEvents,
  fetchBook,
  fetchBranch,
  fetchBranches,
  forkBranch,
  getRequestErrorMessage,
  safeHttpUrl,
  type AppendEventsInput,
  type AppendEventsResult,
  type BookDetail,
  type Branch,
  type BranchDetail,
  type ForkInput,
} from "../lib/books";
import {
  branchLabel,
  eventKindLabel as formatEventKindLabel,
  eventTitle,
} from "../lib/format";
import {
  AppLink,
  bookPath,
  clearLastLocation,
  comparePath,
  getLocationSnapshot,
  graphPath,
  navigate,
  saveLastLocation,
  useDocumentTitle,
  useLocation,
} from "../lib/routing";
import { useSession } from "../lib/session";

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

function eventKindLabel(kind: string, baselineBranch: boolean): string {
  return formatEventKindLabel(kind, { baselineBranch });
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
  const location = useLocation();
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
  const [editEventId, setEditEventId] = useState<string | null>(null);
  const { canWrite } = useSession();
  const [maintenanceOpen, setMaintenanceOpen] = useState(false);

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
  const reloadControllerRef = useRef<AbortController | null>(null);
  const lastScrolledKeyRef = useRef<string | null>(null);
  const branchSnapshotEpochRef = useRef(0);
  const activeViewRef = useRef({
    bookId,
    branchId: effectiveBranchId,
    mounted: true,
  });
  activeViewRef.current.bookId = bookId;
  activeViewRef.current.branchId = effectiveBranchId;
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
  const currentHypothesis = currentBranch?.hypothesis.trim() ?? "";
  const ancestorHypotheses = readyBranch?.activeHypotheses.filter(
    (entry) => entry.branchId !== currentBranch?.id,
  ) ?? [];
  const eventById = new Map(
    readyBranch?.events.map((event) => [event.id, event]) ?? [],
  );
  const selectedEvent = selectedEventId
    ? eventById.get(selectedEventId) ?? null
    : null;
  const headEvent =
    readyBranch?.branch.headEventId
      ? eventById.get(readyBranch.branch.headEventId) ?? null
      : null;

  const bookTitle =
    readyBook?.title.trim() || (readyBook ? "未命名史书" : "正在打开史书");

  useDocumentTitle(`${bookTitle} · regyre`);

  useEffect(() => {
    activeViewRef.current.mounted = true;
    return () => {
      activeViewRef.current.mounted = false;
      branchSnapshotEpochRef.current += 1;
      reloadControllerRef.current?.abort();
      reloadControllerRef.current = null;
    };
  }, []);

  useEffect(() => {
    void bookId;
    void effectiveBranchId;
    branchSnapshotEpochRef.current += 1;
    reloadControllerRef.current?.abort();
    reloadControllerRef.current = null;
  }, [bookId, effectiveBranchId]);

  useEffect(() => {
    if (bookState.status !== "loading") {
      headingRef.current?.focus();
    }
  }, [bookState.status]);

  useEffect(() => {
    void bookRequestKey;
    const controller = new AbortController();
    setBookState({ status: "loading" });
    setBranchState({ status: "idle" });
    setNotice(null);
    setForkEventId(null);
    setEditEventId(null);
    setMaintenanceOpen(false);

    Promise.all([
      fetchBook(bookId, controller.signal),
      fetchBranches(bookId, controller.signal),
    ])
      .then(([book, nextBranches]) => {
        if (controller.signal.aborted) {
          return;
        }
        if (nextBranches.length === 0) {
          throw new Error("这部史书没有可读取的分支。");
        }
        setBookState({
          status: "ready",
          book,
          branches: nextBranches,
        });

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
    if (
      !effectiveBranchId ||
      branchParam === effectiveBranchId ||
      getLocationSnapshot() !== location
    ) {
      return;
    }
    if (branchParam) {
      setNotice("链接中的分支不存在，已打开基线分支。");
    }
    navigate(bookPath(bookId, effectiveBranchId, eventParam), {
      replace: true,
    });
  }, [bookId, branchParam, effectiveBranchId, eventParam, location]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: isCurrentSnapshotRequest is a stable ref-backed helper
  useEffect(() => {
    if (!effectiveBranchId) {
      return;
    }

    const epoch = ++branchSnapshotEpochRef.current;
    reloadControllerRef.current?.abort();
    reloadControllerRef.current = null;
    const controller = new AbortController();
    setBranchState({ status: "loading" });
    setForkEventId(null);
    setEditEventId(null);

    fetchBranch(bookId, effectiveBranchId, controller.signal)
      .then((detail) => {
        if (
          controller.signal.aborted ||
          detail.branch.id !== effectiveBranchId ||
          !isCurrentSnapshotRequest(bookId, detail.branch.id, epoch, controller.signal)
        ) {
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
        if (branchRequestKey > 0) {
          void Promise.all([
            fetchBook(bookId, controller.signal),
            fetchBranches(bookId, controller.signal),
          ])
            .then(([book, branches]) => {
              if (!isCurrentSnapshotRequest(bookId, detail.branch.id, epoch, controller.signal)) {
                return;
              }
              setBookState({ status: "ready", book, branches });
            })
            .catch(() => undefined);
        }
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
    if (branchState.status !== "ready" || getLocationSnapshot() !== location) {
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
  }, [bookId, branchState, effectiveBranchId, eventParam, location]);

  useEffect(() => {
    if (
      !eventParam ||
      !readyBranch ||
      !readyBranch.events.some((event) => event.id === eventParam)
    ) {
      return;
    }

    const scrollKey = `${bookId}:${effectiveBranchId}:${eventParam}`;
    if (lastScrolledKeyRef.current === scrollKey) {
      return;
    }
    lastScrolledKeyRef.current = scrollKey;

    const frame = window.requestAnimationFrame(() => {
      document
        .getElementById(`event-${eventParam}`)
        ?.scrollIntoView({ block: "start" });
    });

    return () => {
      window.cancelAnimationFrame(frame);
    };
  }, [bookId, effectiveBranchId, eventParam, readyBranch]);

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

  function invalidateBranchSnapshots(): number {
    branchSnapshotEpochRef.current += 1;
    reloadControllerRef.current?.abort();
    reloadControllerRef.current = null;
    return branchSnapshotEpochRef.current;
  }

  function beginBranchSnapshotRequest(): {
    epoch: number;
    controller: AbortController;
  } {
    const epoch = invalidateBranchSnapshots();
    const controller = new AbortController();
    reloadControllerRef.current = controller;
    return { epoch, controller };
  }

  function handleBranchChange(nextBranchId: string): void {
    invalidateBranchSnapshots();
    setNotice(null);
    setForkEventId(null);
    setEditEventId(null);
    setMaintenanceOpen(false);
    navigate(bookPath(bookId, nextBranchId));
  }

  function isActiveTarget(
    targetBookId: string,
    targetBranchId: string,
    signal?: AbortSignal,
  ): boolean {
    return (
      activeViewRef.current.mounted &&
      !signal?.aborted &&
      activeViewRef.current.bookId === targetBookId &&
      activeViewRef.current.branchId === targetBranchId
    );
  }

  function isCurrentSnapshotRequest(
    targetBookId: string,
    targetBranchId: string,
    epoch: number,
    signal?: AbortSignal,
  ): boolean {
    return (
      isActiveTarget(targetBookId, targetBranchId, signal) &&
      branchSnapshotEpochRef.current === epoch
    );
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

  function applyReaderSnapshot(
    book: BookDetail,
    branches: Branch[],
    detail: BranchDetail,
  ): void {
    setBookState({
      status: "ready",
      book,
      branches: branches.map((branch) =>
        branch.id === detail.branch.id ? detail.branch : branch,
      ),
    });
    setBranchState({ status: "ready", detail });
  }

  async function reloadCurrentReaderData(): Promise<BranchDetail | null> {
    if (!readyBranch) {
      throw new Error("当前分支尚未读取完成。");
    }

    const targetBookId = bookId;
    const targetBranchId = readyBranch.branch.id;
    const { epoch, controller } = beginBranchSnapshotRequest();

    try {
      const [book, branches, detail] = await Promise.all([
        fetchBook(targetBookId, controller.signal),
        fetchBranches(targetBookId, controller.signal),
        fetchBranch(targetBookId, targetBranchId, controller.signal),
      ]);

      if (!isCurrentSnapshotRequest(targetBookId, targetBranchId, epoch, controller.signal)) {
        return null;
      }

      applyReaderSnapshot(book, branches, detail);
      return detail;
    } catch (error) {
      if (controller.signal.aborted && !isCurrentSnapshotRequest(targetBookId, targetBranchId, epoch)) {
        return null;
      }
      throw error;
    } finally {
      if (reloadControllerRef.current === controller) {
        reloadControllerRef.current = null;
      }
    }
  }

  async function reloadCurrentBranch(): Promise<void> {
    if (!readyBranch) {
      throw new Error("当前分支尚未读取完成。");
    }

    const requestLocation = getLocationSnapshot();
    const detail = await reloadCurrentReaderData();
    if (
      !detail ||
      getLocationSnapshot() !== requestLocation ||
      !isActiveTarget(bookId, detail.branch.id)
    ) {
      return;
    }
    const targetEventId =
      detail.branch.headEventId ?? detail.events.at(-1)?.id ?? null;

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

    const targetBookId = bookId;
    const targetBranchId = readyBranch.branch.id;
    const initialHeadId = readyBranch.branch.headEventId;
    const requestLocation = getLocationSnapshot();
    invalidateBranchSnapshots();
    let result: AppendEventsResult;

    if (input.events.length === 1 && input.causality.length === 0) {
      const [event] = input.events;

      if (!event) {
        throw new Error("续写请求缺少事件。");
      }

      const legacyResult = await appendEvent(targetBookId, targetBranchId, {
        expectedRevision: input.expectedRevision,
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
      result = await appendEvents(targetBookId, targetBranchId, input);
    }

    if (getLocationSnapshot() !== requestLocation || !isActiveTarget(targetBookId, targetBranchId)) {
      return result;
    }

    const { epoch, controller } = beginBranchSnapshotRequest();
    try {
      const [book, detail] = await Promise.all([
        fetchBook(targetBookId, controller.signal),
        fetchBranch(targetBookId, targetBranchId, controller.signal),
      ]);
      if (
        getLocationSnapshot() !== requestLocation ||
        !isCurrentSnapshotRequest(targetBookId, targetBranchId, epoch, controller.signal)
      ) {
        return result;
      }
      const targetEventId =
        result.headEventId ??
        result.events.at(-1)?.id ??
        initialHeadId;

      setBookState((current) => {
        if (current.status !== "ready") {
          return current;
        }

        return {
          ...current,
          book,
          branches: current.branches.map((branch) =>
            branch.id === detail.branch.id ? detail.branch : branch,
          ),
        };
      });
      setBranchState({ status: "ready", detail });
      saveLastLocation(targetBookId, detail.branch.id, targetEventId);
      navigate(bookPath(targetBookId, detail.branch.id, targetEventId), {
        scroll: false,
      });
    } catch (error) {
      if (controller.signal.aborted && !isCurrentSnapshotRequest(targetBookId, targetBranchId, epoch)) {
        return result;
      }
      setNotice(`事件已保存，但刷新当前分支失败。${getRequestErrorMessage(error)}`);
    } finally {
      if (reloadControllerRef.current === controller) {
        reloadControllerRef.current = null;
      }
    }

    return result;
  }

  async function createBranch(input: ForkInput): Promise<void> {
    if (!readyBranch) {
      throw new Error("当前分支尚未读取完成。");
    }

    const targetBookId = bookId;
    const targetBranchId = readyBranch.branch.id;
    const requestLocation = getLocationSnapshot();
    invalidateBranchSnapshots();
    const branch = await forkBranch(
      targetBookId,
      targetBranchId,
      input,
    );
    setForkEventId(null);
    const nextPath = bookPath(
      targetBookId,
      branch.id,
      branch.headEventId ?? input.eventId,
    );
    const { epoch, controller } = beginBranchSnapshotRequest();
    try {
      const [book, branches] = await Promise.all([
        fetchBook(targetBookId, controller.signal),
        fetchBranches(targetBookId, controller.signal),
      ]);
      if (
        getLocationSnapshot() !== requestLocation ||
        !isCurrentSnapshotRequest(targetBookId, targetBranchId, epoch, controller.signal)
      ) {
        return;
      }
      setBookState({
        status: "ready",
        book,
        branches,
      });
      setNotice(
        `已创建分支“${branch.name.trim() || "未命名分支"}”并切换过去。`,
      );
      navigate(nextPath);
    } catch (error) {
      if (controller.signal.aborted && !isCurrentSnapshotRequest(targetBookId, targetBranchId, epoch)) {
        return;
      }
      setBookState((current) => {
        if (current.status !== "ready") {
          return current;
        }
        const exists = current.branches.some((item) => item.id === branch.id);
        return {
          ...current,
          branches: exists
            ? current.branches.map((item) => (item.id === branch.id ? branch : item))
            : [...current.branches, branch],
        };
      });
      setNotice(
        `已创建分支“${branch.name.trim() || "未命名分支"}”，但刷新列表失败。${getRequestErrorMessage(error)}`,
      );
      navigate(nextPath);
    } finally {
      if (reloadControllerRef.current === controller) {
        reloadControllerRef.current = null;
      }
    }
  }

  async function handleEventUpdated(): Promise<void> {
    if (!readyBranch) {
      setEditEventId(null);
      return;
    }
    const targetBookId = bookId;
    const targetBranchId = readyBranch.branch.id;
    setEditEventId(null);

    try {
      const detail = await reloadCurrentReaderData();
      if (!detail || !isActiveTarget(targetBookId, targetBranchId)) {
        return;
      }
      setNotice("事件修订已保存，正文、关系图与比较页会使用最新内容。");
    } catch (error) {
      if (!isActiveTarget(targetBookId, targetBranchId)) {
        return;
      }
      setNotice(
        `事件修订已保存，但刷新当前页失败。${getRequestErrorMessage(error)}`,
      );
    }
  }

  async function handleBranchDeleted(): Promise<void> {
    const targetBookId = bookId;
    invalidateBranchSnapshots();
    const { controller } = beginBranchSnapshotRequest();
    setMaintenanceOpen(false);
    setEditEventId(null);
    try {
      const [book, branches] = await Promise.all([
        fetchBook(targetBookId, controller.signal),
        fetchBranches(targetBookId, controller.signal),
      ]);
      if (controller.signal.aborted) {
        return;
      }
      const baseline =
        branches.find((branch) => branch.id === book.baselineBranchId) ??
        branches.find((branch) => branch.baseline);

      if (!baseline) {
        setNotice("分支已删除，但未找到可打开的基线分支。");
        navigate(bookPath(targetBookId), { replace: true });
        return;
      }

      setBookState({ status: "ready", book, branches });
      setBranchState({ status: "idle" });
      saveLastLocation(targetBookId, baseline.id, baseline.headEventId);
      setNotice("分支及其独有记录已删除。");
      navigate(bookPath(targetBookId, baseline.id), { replace: true });
    } catch (error) {
      if (controller.signal.aborted) {
        return;
      }
      if (error instanceof ApiError && error.code === "not_found") {
        clearLastLocation(targetBookId);
        navigate("/", { replace: true });
        return;
      }
      setNotice(`分支已删除，但刷新基线失败。${getRequestErrorMessage(error)}`);
      navigate(bookPath(targetBookId), { replace: true });
    } finally {
      if (reloadControllerRef.current === controller) {
        reloadControllerRef.current = null;
      }
    }
  }

  async function handleBookDeleted(): Promise<void> {
    clearLastLocation(bookId);
    navigate("/");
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
            深链可能已失效，或服务与数据库尚未就绪。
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

        {/* biome-ignore lint/a11y/useSemanticElements: flex controls group preserves layout */}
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
          <AppLink
            className="button button--secondary"
            href={graphPath(bookId, currentBranch?.id, readyBranch ? selectedEventId : null)}
          >
            关系图
          </AppLink>
          <button
            className="button button--secondary"
            type="button"
            onClick={() => copyEventLink(selectedEventId)}
            disabled={!readyBranch}
          >
            复制当前页链接
          </button>
          {canWrite && (
            <button
              className="button button--secondary"
              type="button"
              onClick={() => setMaintenanceOpen((current) => !current)}
              aria-expanded={maintenanceOpen}
              aria-controls="book-maintenance-panel"
            >
              {maintenanceOpen ? "收起维护" : "维护史书"}
            </button>
          )}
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

      {canWrite && maintenanceOpen && currentBranch && (
        <div id="book-maintenance-panel">
          <BookMaintenance
            book={book}
            branch={currentBranch}
            onClose={() => setMaintenanceOpen(false)}
            onReload={async () => {
              await reloadCurrentReaderData();
            }}
            onBranchDeleted={handleBranchDeleted}
            onBookDeleted={handleBookDeleted}
          />
        </div>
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
            <p className="branch-context__revision">
              内容版本 {readyBranch?.revision ?? book.revision}
            </p>
          </div>

          {currentHypothesis ? (
            <div className="branch-context__hypothesis">
              <h3>当前假设</h3>
              <p>{currentHypothesis}</p>
            </div>
          ) : (
            <p className="branch-context__baseline-copy">
              {canWrite
                ? "沿已记录事件继续阅读和续写。"
                : "沿已记录事件顺序浏览基线。"}
            </p>
          )}

          {ancestorHypotheses.length > 0 && (
            <details className="ancestor-hypotheses">
              <summary>祖先假设（{ancestorHypotheses.length}）</summary>
              <ol>
                {ancestorHypotheses.map((entry) => {
                  const forkEvent = eventById.get(entry.forkEventId);
                  const context =
                    forkEvent?.title.trim() ||
                    "分叉点";

                  return (
                    <li key={entry.branchId}>
                      <strong>{entry.branchName}</strong>
                      <span>在《{context}》处</span>
                      <p>{entry.hypothesis}</p>
                    </li>
                  );
                })}
              </ol>
            </details>
          )}
        </section>
      )}

      <div className={`reader-layout${canWrite ? "" : " reader-layout--readonly"}`}>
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
              <p>
                {canWrite
                  ? "在续写表单中写下第一条有来源的记录。"
                  : "这部史书目前还没有可浏览的记录。"}
              </p>
            </section>
          )}

          {readyBranch && readyBranch.events.length > 0 && (
            <ol className="event-list">
              {readyBranch.events.map((event) => {
                const isSelected = event.id === selectedEventId;
                const title = eventTitle(event);
                const isSpeculation = event.kind === "speculation";
                const forkFormId = `fork-${event.id}`;
                const editFormId = `edit-${event.id}`;
                const forkHypothesis =
                  readyBranch.branch.forkEventId === event.id
                    ? readyBranch.branch.hypothesis.trim()
                    : "";
                const compareBranches = comparisonPair(
                  branches,
                  event.id,
                  readyBranch.branch.id,
                );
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
                              scroll={false}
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
                                        scroll={false}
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
                                        scroll={false}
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
                          {canWrite && (
                            <button
                              className="text-button"
                              type="button"
                              onClick={() => {
                                setEditEventId((current) =>
                                  current === event.id ? null : event.id,
                                );
                                setForkEventId(null);
                              }}
                              aria-label={`修订《${title}》`}
                              aria-expanded={editEventId === event.id}
                              aria-controls={
                                editEventId === event.id
                                  ? editFormId
                                  : undefined
                              }
                            >
                              修订事件
                            </button>
                          )}
                          {canWrite && (
                            <button
                              className="text-button"
                              type="button"
                              onClick={() => {
                                setForkEventId((current) =>
                                  current === event.id ? null : event.id,
                                );
                                setEditEventId(null);
                              }}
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
                          )}
                          {compareBranches && (
                            <AppLink
                              className="text-button"
                              href={comparePath(
                                bookId,
                                event.id,
                                compareBranches[0],
                                compareBranches[1],
                              )}
                              aria-label={`比较《${title}》之后的两个分支`}
                            >
                              比较后续
                            </AppLink>
                          )}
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
                      {editEventId === event.id && (
                        <EventEditForm
                          key={event.id}
                          formId={editFormId}
                          bookId={bookId}
                          branchId={readyBranch.branch.id}
                          event={event}
                          expectedRevision={readyBranch.revision}
                          expectedHeadId={readyBranch.branch.headEventId}
                          onUpdated={handleEventUpdated}
                          onReload={async () => {
                            await reloadCurrentReaderData();
                          }}
                          onCancel={() => setEditEventId(null)}
                        />
                      )}
                    </article>
                  </li>
                );
              })}
            </ol>
          )}
        </section>

        {canWrite && (
          <aside className="reader-aside">
            {readyBranch ? (
              <>
                <AgentHandoff
                  key={`${bookId}:${readyBranch.branch.id}`}
                  bookId={bookId}
                  bookTitle={bookTitle}
                  branch={readyBranch.branch}
                  revision={readyBranch.revision}
                  selectedEvent={selectedEvent}
                  headEvent={headEvent}
                  onOpenNewHead={(detail) => {
                    if (!isActiveTarget(bookId, detail.branch.id)) {
                      return;
                    }
                    setBranchState({ status: "ready", detail });
                    setNotice(null);
                    void reloadCurrentReaderData().catch(() => undefined);
                  }}
                />
                <EventComposer
                  key={readyBranch.branch.id}
                  branch={readyBranch.branch}
                  visibleEvents={readyBranch.events}
                  expectedRevision={readyBranch.revision}
                  expectedHeadId={readyBranch.branch.headEventId}
                  onAppend={appendToCurrentBranch}
                  onReloadHead={reloadCurrentBranch}
                />
              </>
            ) : (
              <div className="composer-placeholder">
                <p>分支正文读取后即可继续写。</p>
              </div>
            )}
          </aside>
        )}
      </div>
    </main>
  );
}
