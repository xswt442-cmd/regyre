import {
  type FormEvent,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import {
  ApiError,
  appendEvent,
  fetchBook,
  fetchBranch,
  fetchBranches,
  getRequestErrorMessage,
  type AppendEventInput,
  type AppendEventResult,
  type BookDetail,
  type Branch,
  type BranchDetail,
  type EventInput,
  type Source,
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

interface SourceDraft {
  key: string;
  label: string;
  url: string;
}

interface EventDraft {
  title: string;
  body: string;
  displayTime: string;
  sources: SourceDraft[];
}

interface SourceFieldErrors {
  label?: string;
  url?: string;
}

interface EventFieldErrors {
  title?: string;
  body?: string;
  sources: Record<string, SourceFieldErrors>;
}

interface EventFailure {
  message: string;
  canReloadHead: boolean;
  currentHeadId: string | null;
}

const emptyDraft: EventDraft = {
  title: "",
  body: "",
  displayTime: "",
  sources: [],
};

function createOperationId(): string {
  return crypto.randomUUID();
}

function createSourceDraft(): SourceDraft {
  return {
    key: crypto.randomUUID(),
    label: "",
    url: "",
  };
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
  return branch.baseline ? `${name}（基线）` : name;
}

function eventKindLabel(kind: string): string {
  return kind === "baseline" ? "基线记录" : "推演记录";
}

function normalizedEvent(draft: EventDraft): EventInput {
  const displayTime = draft.displayTime.trim();
  const sources: Source[] = draft.sources.map((source) => {
    const url = source.url.trim();

    if (url) {
      return {
        label: source.label.trim(),
        url,
      };
    }

    return {
      label: source.label.trim(),
    };
  });

  if (displayTime) {
    return {
      title: draft.title.trim(),
      body: draft.body.trim(),
      displayTime,
      sources,
    };
  }

  return {
    title: draft.title.trim(),
    body: draft.body.trim(),
    sources,
  };
}

function validateEventDraft(draft: EventDraft): EventFieldErrors {
  const errors: EventFieldErrors = { sources: {} };

  if (!draft.title.trim()) {
    errors.title = "请填写事件标题。";
  }

  if (!draft.body.trim()) {
    errors.body = "请填写事件正文。";
  }

  for (const source of draft.sources) {
    const sourceErrors: SourceFieldErrors = {};

    if (!source.label.trim()) {
      sourceErrors.label = "请填写来源说明。";
    }

    if (source.url.trim() && !safeHttpUrl(source.url.trim())) {
      sourceErrors.url = "请输入完整的 http 或 https 链接。";
    }

    if (sourceErrors.label || sourceErrors.url) {
      errors.sources[source.key] = sourceErrors;
    }
  }

  return errors;
}

function hasEventErrors(errors: EventFieldErrors): boolean {
  return Boolean(
    errors.title ||
      errors.body ||
      Object.keys(errors.sources).length > 0,
  );
}

interface EventComposerProps {
  branch: Branch;
  expectedHeadId: string | null;
  onAppend: (input: AppendEventInput) => Promise<AppendEventResult>;
  onReloadHead: () => Promise<void>;
}

function EventComposer({
  branch,
  expectedHeadId,
  onAppend,
  onReloadHead,
}: EventComposerProps) {
  const baseId = useId();
  const submitRef = useRef(false);
  const operationRef = useRef<{
    id: string;
    payloadKey: string | null;
  }>({
    id: createOperationId(),
    payloadKey: null,
  });
  const [draft, setDraft] = useState<EventDraft>(emptyDraft);
  const [errors, setErrors] = useState<EventFieldErrors>({ sources: {} });
  const [failure, setFailure] = useState<EventFailure | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [reloading, setReloading] = useState(false);

  const titleId = `${baseId}-title`;
  const bodyId = `${baseId}-body`;
  const displayTimeId = `${baseId}-display-time`;
  const titleErrorId = `${baseId}-title-error`;
  const bodyErrorId = `${baseId}-body-error`;

  function updateSource(
    key: string,
    patch: Partial<Pick<SourceDraft, "label" | "url">>,
  ): void {
    setDraft((current) => ({
      ...current,
      sources: current.sources.map((source) =>
        source.key === key ? { ...source, ...patch } : source,
      ),
    }));
    setErrors((current) => {
      const nextSources = { ...current.sources };
      delete nextSources[key];
      return { ...current, sources: nextSources };
    });
    setFailure(null);
    setStatus(null);
  }

  function addSource(): void {
    setDraft((current) => ({
      ...current,
      sources: [...current.sources, createSourceDraft()],
    }));
    setFailure(null);
    setStatus(null);
  }

  function removeSource(key: string): void {
    setDraft((current) => ({
      ...current,
      sources: current.sources.filter((source) => source.key !== key),
    }));
    setErrors((current) => {
      const nextSources = { ...current.sources };
      delete nextSources[key];
      return { ...current, sources: nextSources };
    });
    setFailure(null);
    setStatus(null);
  }

  async function reloadHead(): Promise<void> {
    if (reloading) {
      return;
    }

    setReloading(true);
    setFailure(null);

    try {
      await onReloadHead();
      setStatus("已读取最新末尾。草稿仍在，可以再次保存。");
    } catch (error) {
      setFailure({
        message: getRequestErrorMessage(error),
        canReloadHead: false,
        currentHeadId: null,
      });
    } finally {
      setReloading(false);
    }
  }

  async function handleSubmit(
    event: FormEvent<HTMLFormElement>,
  ): Promise<void> {
    event.preventDefault();

    if (submitRef.current) {
      return;
    }

    const nextErrors = validateEventDraft(draft);
    setErrors(nextErrors);
    setFailure(null);
    setStatus(null);

    if (hasEventErrors(nextErrors)) {
      return;
    }

    const input = normalizedEvent(draft);
    const payloadKey = JSON.stringify({
      expectedHeadId,
      event: input,
    });

    if (operationRef.current.payloadKey !== payloadKey) {
      operationRef.current = {
        id: createOperationId(),
        payloadKey,
      };
    }

    submitRef.current = true;
    setSubmitting(true);

    try {
      await onAppend({
        operationId: operationRef.current.id,
        expectedHeadId,
        event: input,
      });
      setDraft(emptyDraft);
      setErrors({ sources: {} });
      setStatus("事件已保存到当前分支末尾。");
      operationRef.current = {
        id: createOperationId(),
        payloadKey: null,
      };
    } catch (error) {
      const isHeadConflict =
        error instanceof ApiError &&
        error.code === "conflict" &&
        error.currentHeadId !== null;

      setFailure({
        message: getRequestErrorMessage(error),
        canReloadHead: isHeadConflict,
        currentHeadId:
          error instanceof ApiError ? error.currentHeadId : null,
      });
    } finally {
      submitRef.current = false;
      setSubmitting(false);
    }
  }

  return (
    <section className="composer" aria-labelledby="composer-title">
      <header className="composer__header">
        <h2 id="composer-title">继续写</h2>
        <p>
          保存到 <strong>{branchLabel(branch)}</strong> 的当前末尾。
        </p>
      </header>

      <form
        className="event-form"
        name="event-composer"
        onSubmit={handleSubmit}
        aria-labelledby="composer-title"
        aria-busy={submitting}
        noValidate
      >
        <div className="field">
          <label htmlFor={titleId}>事件标题</label>
          <input
            className="input"
            id={titleId}
            name="event-title"
            value={draft.title}
            onChange={(event) => {
              setDraft((current) => ({
                ...current,
                title: event.target.value,
              }));
              setErrors((current) => ({ ...current, title: undefined }));
              setFailure(null);
              setStatus(null);
            }}
            aria-invalid={Boolean(errors.title)}
            aria-describedby={errors.title ? titleErrorId : undefined}
            autoComplete="off"
            disabled={submitting}
          />
          {errors.title && (
            <p className="field-error" id={titleErrorId}>
              {errors.title}
            </p>
          )}
        </div>

        <div className="field">
          <label htmlFor={bodyId}>事件正文</label>
          <textarea
            className="textarea"
            id={bodyId}
            name="event-body"
            value={draft.body}
            onChange={(event) => {
              setDraft((current) => ({
                ...current,
                body: event.target.value,
              }));
              setErrors((current) => ({ ...current, body: undefined }));
              setFailure(null);
              setStatus(null);
            }}
            aria-invalid={Boolean(errors.body)}
            aria-describedby={errors.body ? bodyErrorId : undefined}
            rows={8}
            disabled={submitting}
          />
          {errors.body && (
            <p className="field-error" id={bodyErrorId}>
              {errors.body}
            </p>
          )}
        </div>

        <div className="field">
          <label htmlFor={displayTimeId}>日期或版本</label>
          <input
            className="input"
            id={displayTimeId}
            name="display-time"
            value={draft.displayTime}
            onChange={(event) => {
              setDraft((current) => ({
                ...current,
                displayTime: event.target.value,
              }));
              setFailure(null);
              setStatus(null);
            }}
            placeholder="例如：约 1840 年、v2.1"
            autoComplete="off"
            disabled={submitting}
          />
          <p className="field-hint">
            可选。按资料原样填写，不必是精确日期。
          </p>
        </div>

        <fieldset className="source-editor">
          <legend>资料来源</legend>
          <p className="field-hint">
            可暂不附来源。阅读页会明确标出无来源记录。
          </p>

          {draft.sources.map((source, index) => {
            const sourceErrors = errors.sources[source.key];
            const labelId = `${baseId}-source-label-${source.key}`;
            const urlId = `${baseId}-source-url-${source.key}`;
            const labelErrorId = `${baseId}-source-label-error-${source.key}`;
            const urlErrorId = `${baseId}-source-url-error-${source.key}`;

            return (
              <div className="source-row" key={source.key}>
                <div className="source-row__header">
                  <span className="source-row__number">来源 {index + 1}</span>
                  <button
                    className="text-button"
                    type="button"
                    onClick={() => removeSource(source.key)}
                    aria-label={`删除第 ${index + 1} 条来源`}
                    disabled={submitting}
                  >
                    删除
                  </button>
                </div>

                <div className="field">
                  <label htmlFor={labelId}>来源说明</label>
                  <input
                    className="input"
                    id={labelId}
                    name={`source-label-${index}`}
                    value={source.label}
                    onChange={(event) =>
                      updateSource(source.key, {
                        label: event.target.value,
                      })
                    }
                    aria-invalid={Boolean(sourceErrors?.label)}
                    aria-describedby={
                      sourceErrors?.label ? labelErrorId : undefined
                    }
                    placeholder="例如：馆藏档案编号、访谈或文章"
                    autoComplete="off"
                    disabled={submitting}
                  />
                  {sourceErrors?.label && (
                    <p className="field-error" id={labelErrorId}>
                      {sourceErrors.label}
                    </p>
                  )}
                </div>

                <div className="field">
                  <label htmlFor={urlId}>来源链接</label>
                  <input
                    className="input"
                    id={urlId}
                    name={`source-url-${index}`}
                    type="url"
                    value={source.url}
                    onChange={(event) =>
                      updateSource(source.key, {
                        url: event.target.value,
                      })
                    }
                    aria-invalid={Boolean(sourceErrors?.url)}
                    aria-describedby={
                      sourceErrors?.url ? urlErrorId : undefined
                    }
                    placeholder="https://"
                    inputMode="url"
                    autoComplete="url"
                    disabled={submitting}
                  />
                  {sourceErrors?.url && (
                    <p className="field-error" id={urlErrorId}>
                      {sourceErrors.url}
                    </p>
                  )}
                </div>
              </div>
            );
          })}

          <button
            className="button button--secondary"
            type="button"
            onClick={addSource}
            disabled={submitting}
          >
            添加来源
          </button>
        </fieldset>

        {failure && (
          <div className="status-message status-message--error" role="alert">
            <p>{failure.message}</p>
            {failure.currentHeadId && (
              <p className="status-message__detail">
                服务端当前末尾：<code>{failure.currentHeadId}</code>
              </p>
            )}
            {failure.canReloadHead && (
              <button
                className="button button--secondary"
                type="button"
                onClick={reloadHead}
                disabled={reloading || submitting}
              >
                {reloading ? "正在读取…" : "读取最新末尾"}
              </button>
            )}
          </div>
        )}

        {status && (
          <p className="status-message status-message--success" role="status">
            {status}
          </p>
        )}

        <button
          className="button button--primary button--full"
          type="submit"
          disabled={submitting}
        >
          {submitting ? "正在保存…" : "保存事件"}
        </button>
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
  const readyBranch =
    branchState.status === "ready" ? branchState.detail : null;
  const selectedEventId = readyBranch
    ? (eventParam &&
        readyBranch.events.some((event) => event.id === eventParam)
        ? eventParam
        : readyBranch.branch.headEventId ??
          readyBranch.events.at(-1)?.id ??
          null)
    : eventParam;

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

    if (
      bookState.branches.some((branch) => branch.id === branchParam)
    ) {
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

    fetchBranch(bookId, effectiveBranchId, controller.signal)
      .then((detail) => {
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
  }, [bookId, branchState, eventParam]);

  useEffect(() => {
    if (!eventParam || branchState.status !== "ready") {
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
  }, [eventParam, branchState.status]);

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
    const branch = branches.find((item) => item.id === nextBranchId);
    setNotice(null);
    navigate(bookPath(bookId, nextBranchId, branch?.headEventId));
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
    input: AppendEventInput,
  ): Promise<AppendEventResult> {
    if (!readyBranch) {
      throw new Error("当前分支尚未读取完成。");
    }

    const result = await appendEvent(
      bookId,
      readyBranch.branch.id,
      input,
    );
    const nextEvents = readyBranch.events.some(
      (item) => item.id === result.event.id,
    )
      ? readyBranch.events
      : [...readyBranch.events, result.event];
    const nextDetail: BranchDetail = {
      branch: {
        ...readyBranch.branch,
        headEventId: result.headEventId,
      },
      events: nextEvents,
    };

    setBranchState({ status: "ready", detail: nextDetail });
    updateBranchMetadata(nextDetail);
    saveLastLocation(bookId, nextDetail.branch.id, result.event.id);
    navigate(bookPath(bookId, nextDetail.branch.id, result.event.id));

    return result;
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
  const currentBranch =
    readyBranch?.branch ?? requestedBranch ?? fallbackBranch;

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
                const eventTitle = event.title.trim() || "未命名事件";

                return (
                  <li
                    className={`event-item${isSelected ? " event-item--selected" : ""}`}
                    id={`event-${event.id}`}
                    key={event.id}
                  >
                    <article>
                      <header className="event-heading">
                        <div className="event-heading__main">
                          <p className="event-kind">
                            {eventKindLabel(event.kind)}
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
                              {eventTitle}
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

                      <footer className="event-footer">
                        <div>
                          {event.sources.length > 0 ? (
                            <ul
                              className="source-list"
                              aria-label={`《${eventTitle}》的资料来源`}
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
                        <button
                          className="text-button"
                          type="button"
                          onClick={() => copyEventLink(event.id)}
                          aria-label={`复制《${eventTitle}》链接`}
                        >
                          复制链接
                        </button>
                      </footer>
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
