import {
  type FormEvent,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import "../styles/maintenance.css";
import {
  ApiError,
  getRequestErrorMessage,
  safeHttpUrl,
  updateEvent,
  type ChronicleEvent,
  type EventInput,
  type MutationResult,
  type Source,
} from "../lib/books";
import { useDraftSnapshot } from "../lib/useDraftSnapshot";
import { generateUuid } from "../lib/uuid";

interface SourceDraft {
  key: string;
  label: string;
  url: string;
}

interface SourceErrors {
  label?: string;
  url?: string;
}

interface EventErrors {
  title?: string;
  body?: string;
  sources: Record<string, SourceErrors>;
}

interface EventEditFormProps {
  formId: string;
  bookId: string;
  branchId: string;
  event: ChronicleEvent;
  expectedRevision: number;
  expectedHeadId: string | null;
  onUpdated: (result: MutationResult) => Promise<void>;
  onReload: () => Promise<void>;
  onCancel: () => void;
}

function sourceDraft(source: Source): SourceDraft {
  return {
    key: generateUuid(),
    label: source.label,
    url: source.url ?? "",
  };
}

interface EventSnapshot {
  revision: number;
  headId: string | null;
  eventId: string;
  title: string;
  body: string;
  displayTime: string;
  sources: Source[];
}

function normalizeSources(sources: readonly { label: string; url?: string }[]): Source[] {
  return sources.map((source) => {
    const url = (source.url ?? "").trim();
    return url
      ? { label: source.label.trim(), url }
      : { label: source.label.trim() };
  });
}

function sameSourceLists(
  left: readonly { label: string; url?: string }[],
  right: readonly { label: string; url?: string }[],
): boolean {
  const normalizedLeft = normalizeSources(left);
  const normalizedRight = normalizeSources(right);
  if (normalizedLeft.length !== normalizedRight.length) {
    return false;
  }
  return normalizedLeft.every(
    (source, index) =>
      source.label === normalizedRight[index]?.label &&
      (source.url ?? "") === (normalizedRight[index]?.url ?? ""),
  );
}

function createEventSnapshot(
  revision: number,
  headId: string | null,
  event: ChronicleEvent,
): EventSnapshot {
  return {
    revision,
    headId,
    eventId: event.id,
    title: event.title,
    body: event.body,
    displayTime: event.displayTime ?? "",
    sources: normalizeSources(event.sources),
  };
}

export default function EventEditForm({
  formId,
  bookId,
  branchId,
  event,
  expectedRevision,
  expectedHeadId,
  onUpdated,
  onReload,
  onCancel,
}: EventEditFormProps) {
  const baseId = useId();
  const submitRef = useRef(false);
  const [title, setTitle] = useState(event.title);
  const [body, setBody] = useState(event.body);
  const [displayTime, setDisplayTime] = useState(event.displayTime ?? "");
  const [sources, setSources] = useState<SourceDraft[]>(() =>
    event.sources.map(sourceDraft),
  );
  const [errors, setErrors] = useState<EventErrors>({ sources: {} });
  const [requestError, setRequestError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [preview, setPreview] = useState<MutationResult | null>(null);
  const [canReload, setCanReload] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [reloading, setReloading] = useState(false);

  const latestSnapshot = useMemo(
    () => createEventSnapshot(expectedRevision, expectedHeadId, event),
    [expectedRevision, expectedHeadId, event],
  );
  const { snapshot, setSnapshot, externallyChanged, staleDraft } =
    useDraftSnapshot({
      latest: latestSnapshot,
      isDirty: (snap) =>
        title !== snap.title ||
        body !== snap.body ||
        displayTime !== snap.displayTime ||
        !sameSourceLists(sources, snap.sources),
      isEqual: (left, right) =>
        left.revision === right.revision &&
        left.headId === right.headId &&
        left.eventId === right.eventId &&
        left.title === right.title &&
        left.body === right.body &&
        left.displayTime === right.displayTime &&
        sameSourceLists(left.sources, right.sources),
      onSync: (next) => {
        setPreview(null);
        setTitle(next.title);
        setBody(next.body);
        setDisplayTime(next.displayTime);
        setSources(next.sources.map(sourceDraft));
        setErrors({ sources: {} });
        setRequestError(null);
        setCanReload(false);
      },
    });
  useEffect(() => {
    if (externallyChanged) {
      setPreview(null);
    }
  }, [externallyChanged]);
  const eventContentChanged =
    event.id !== snapshot.eventId ||
    event.title !== snapshot.title ||
    event.body !== snapshot.body ||
    (event.displayTime ?? "") !== snapshot.displayTime ||
    !sameSourceLists(event.sources, snapshot.sources);

  const titleId = `${baseId}-title`;
  const bodyId = `${baseId}-body`;
  const displayTimeId = `${baseId}-display-time`;
  const titleErrorId = `${baseId}-title-error`;
  const bodyErrorId = `${baseId}-body-error`;
  const headingId = `${baseId}-heading`;
  const confirmationTitleId = `${baseId}-confirmation-title`;
  const confirmationDescriptionId = `${baseId}-confirmation-description`;
  const eventTitle = event.title.trim() || "未命名事件";

  function clearPreview(): void {
    setPreview(null);
    setRequestError(null);
    setStatus(null);
    setCanReload(false);
  }

  function updateTitle(value: string): void {
    setTitle(value);
    setErrors((current) => ({ ...current, title: undefined }));
    clearPreview();
  }

  function updateBody(value: string): void {
    setBody(value);
    setErrors((current) => ({ ...current, body: undefined }));
    clearPreview();
  }

  function updateDisplayTime(value: string): void {
    setDisplayTime(value);
    clearPreview();
  }

  function updateSource(
    sourceKey: string,
    patch: Partial<Pick<SourceDraft, "label" | "url">>,
  ): void {
    setSources((current) =>
      current.map((source) =>
        source.key === sourceKey ? { ...source, ...patch } : source,
      ),
    );
    setErrors((current) => {
      const nextSources = { ...current.sources };
      delete nextSources[sourceKey];
      return { ...current, sources: nextSources };
    });
    clearPreview();
  }

  function addSource(): void {
    setSources((current) => [
      ...current,
      { key: generateUuid(), label: "", url: "" },
    ]);
    clearPreview();
  }

  function removeSource(sourceKey: string): void {
    setSources((current) =>
      current.filter((source) => source.key !== sourceKey),
    );
    setErrors((current) => {
      const nextSources = { ...current.sources };
      delete nextSources[sourceKey];
      return { ...current, sources: nextSources };
    });
    clearPreview();
  }

  function normalizedInput(): EventInput {
    const normalizedSources: Source[] = sources.map((source) => {
      const url = source.url.trim();
      return url
        ? { label: source.label.trim(), url }
        : { label: source.label.trim() };
    });
    const normalizedDisplayTime = displayTime.trim();

    return {
      title: title.trim(),
      body: body.trim(),
      displayTime: normalizedDisplayTime || undefined,
      sources: normalizedSources,
    };
  }

  function validate(): EventErrors {
    const next: EventErrors = { sources: {} };

    if (!title.trim()) {
      next.title = "请填写事件标题。";
    }

    if (!body.trim()) {
      next.body = "请填写事件正文。";
    }

    for (const source of sources) {
      const sourceErrors: SourceErrors = {};

      if (!source.label.trim()) {
        sourceErrors.label = "请填写来源说明。";
      }

      if (source.url.trim() && !safeHttpUrl(source.url)) {
        sourceErrors.url = "请输入完整的 http 或 https 链接。";
      }

      if (sourceErrors.label || sourceErrors.url) {
        next.sources[source.key] = sourceErrors;
      }
    }

    return next;
  }

  function applyLatestEvent(): void {
    setTitle(event.title);
    setBody(event.body);
    setDisplayTime(event.displayTime ?? "");
    setSources(event.sources.map(sourceDraft));
    setSnapshot(createEventSnapshot(expectedRevision, expectedHeadId, event));
    setErrors({ sources: {} });
    setRequestError(null);
    setPreview(null);
    setCanReload(false);
    setStatus("已加载最新事件内容，可在当前版本继续修订。");
  }

  function confirmDraftOnLatestHistory(): void {
    setSnapshot(createEventSnapshot(expectedRevision, expectedHeadId, event));
    setRequestError(null);
    setPreview(null);
    setCanReload(false);
    setStatus("已确认基于最新历史保留当前草稿，可以重新检查并保存。");
  }

  async function save(confirmedBranchIds?: string[]): Promise<void> {
    if (submitRef.current || staleDraft) {
      return;
    }

    const nextErrors = validate();
    setErrors(nextErrors);
    setRequestError(null);
    setStatus(null);
    setCanReload(false);

    if (
      nextErrors.title ||
      nextErrors.body ||
      Object.keys(nextErrors.sources).length > 0
    ) {
      return;
    }

    submitRef.current = true;
    setSubmitting(true);

    try {
      const result = await updateEvent(bookId, branchId, event.id, {
        event: normalizedInput(),
        expectedRevision: snapshot.revision,
        expectedHeadId: snapshot.headId,
        confirmedBranchIds,
      });

      if (result.confirmationRequired) {
        setPreview(result);
        setStatus(
          `这次修订会影响 ${result.affectedBranches.length} 条分支。确认范围后再保存。`,
        );
        return;
      }

      setPreview(null);
      setStatus("事件修订已保存。");
      await onUpdated(result);
    } catch (error) {
      setRequestError(getRequestErrorMessage(error));
      setCanReload(error instanceof ApiError && error.code === "conflict");
    } finally {
      submitRef.current = false;
      setSubmitting(false);
    }
  }

  function handleSubmit(submitEvent: FormEvent<HTMLFormElement>): void {
    submitEvent.preventDefault();
    void save();
  }

  async function reloadVersion(): Promise<void> {
    if (reloading) {
      return;
    }

    setReloading(true);
    setRequestError(null);

    try {
      await onReload();
      setPreview(null);
      setCanReload(false);
    } catch (error) {
      setRequestError(getRequestErrorMessage(error));
    } finally {
      setReloading(false);
    }
  }

  return (
    <section
      className="event-edit"
      id={formId}
      aria-labelledby={headingId}
    >
      <header className="event-edit__header">
        <div>
          <h4 id={headingId}>编辑事件《{eventTitle}》</h4>
          <p>
            草稿快照版本 <strong>{snapshot.revision}</strong>
            {staleDraft ? `（当前最新为版本 ${expectedRevision}）` : ""}
            。事件 ID、前驱与因果边保持不变。
          </p>
        </div>
        <button
          className="text-button"
          type="button"
          onClick={onCancel}
          disabled={submitting}
        >
          取消修订
        </button>
      </header>

      <form
        className="event-edit__form"
        onSubmit={handleSubmit}
        aria-labelledby={headingId}
        aria-busy={submitting}
        noValidate
      >
        <div className="field">
          <label htmlFor={titleId}>事件标题</label>
          <input
            className="input"
            id={titleId}
            name="event-title"
            value={title}
            onChange={(changeEvent) => updateTitle(changeEvent.target.value)}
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
            value={body}
            onChange={(changeEvent) => updateBody(changeEvent.target.value)}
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
            name="event-display-time"
            value={displayTime}
            onChange={(changeEvent) =>
              updateDisplayTime(changeEvent.target.value)
            }
            placeholder="例如：约 1840 年、v2.1"
            autoComplete="off"
            disabled={submitting}
          />
        </div>

        <fieldset className="event-edit__sources">
          <legend>资料来源</legend>
          {sources.length === 0 && (
            <p className="field-hint">当前事件没有资料来源。</p>
          )}
          {sources.map((source, index) => {
            const labelId = `${baseId}-source-label-${source.key}`;
            const urlId = `${baseId}-source-url-${source.key}`;
            const labelErrorId = `${baseId}-source-label-error-${source.key}`;
            const urlErrorId = `${baseId}-source-url-error-${source.key}`;
            const sourceErrors = errors.sources[source.key];

            return (
              <div className="event-edit__source" key={source.key}>
                <div className="event-edit__source-heading">
                  <span>来源 {index + 1}</span>
                  <button
                    className="text-button"
                    type="button"
                    onClick={() => removeSource(source.key)}
                    disabled={submitting}
                  >
                    删除来源
                  </button>
                </div>
                <div className="field">
                  <label htmlFor={labelId}>来源说明</label>
                  <input
                    className="input"
                    id={labelId}
                    value={source.label}
                    onChange={(changeEvent) =>
                      updateSource(source.key, {
                        label: changeEvent.target.value,
                      })
                    }
                    aria-invalid={Boolean(sourceErrors?.label)}
                    aria-describedby={
                      sourceErrors?.label ? labelErrorId : undefined
                    }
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
                    type="url"
                    value={source.url}
                    onChange={(changeEvent) =>
                      updateSource(source.key, {
                        url: changeEvent.target.value,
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

        {preview?.confirmationRequired && (
          <section
            className="event-edit__confirmation"
            role="alertdialog"
            aria-modal="false"
            aria-labelledby={confirmationTitleId}
            aria-describedby={confirmationDescriptionId}
          >
            <h5 id={confirmationTitleId}>
              确认受影响分支
            </h5>
            <p id={confirmationDescriptionId}>
              这个事件被共享，修订会同步改变以下分支中的正文：
            </p>
            <ul>
              {preview.affectedBranches.map((branch) => (
                <li key={branch.id}>
                  <strong>{branch.name.trim() || "未命名分支"}</strong>
                  <code>{branch.id}</code>
                </li>
              ))}
            </ul>
            <div className="event-edit__actions">
              <button
                className="button button--danger"
                type="button"
                onClick={() =>
                  void save(
                    preview.affectedBranches.map((branch) => branch.id),
                  )
                }
                disabled={submitting}
              >
                {submitting
                  ? "正在保存…"
                  : `确认修订（影响 ${preview.affectedBranches.length} 条分支）`}
              </button>
              <button
                className="button button--quiet"
                type="button"
                onClick={() => {
                  setPreview(null);
                  setStatus(null);
                }}
                disabled={submitting}
              >
                取消确认
              </button>
            </div>
          </section>
        )}

        {staleDraft && (
          <div className="status-message status-message--error" role="alert">
            <p>
              该事件或分支历史在打开修订后已发生外部变更（草稿基于版本 {snapshot.revision}，当前最新为版本{" "}
              {expectedRevision}）。请先核对最新历史，再决定同步覆盖草稿或保留当前草稿。
            </p>
            {eventContentChanged && (
              <p className="status-message__detail">
                最新服务端标题：《{event.title.trim() || "未命名事件"}》
                <br />
                最新服务端正文：{event.body}
              </p>
            )}
            <div className="event-edit__actions">
              <button
                className="button button--secondary"
                type="button"
                onClick={applyLatestEvent}
                disabled={submitting}
              >
                加载最新内容（放弃草稿）
              </button>
              <button
                className="button button--quiet"
                type="button"
                onClick={confirmDraftOnLatestHistory}
                disabled={submitting}
              >
                确认基于最新历史保留当前草稿
              </button>
            </div>
          </div>
        )}

        {requestError && (
          <div className="status-message status-message--error" role="alert">
            <p>{requestError}</p>
            {canReload && (
              <button
                className="button button--secondary"
                type="button"
                onClick={() => void reloadVersion()}
                disabled={reloading || submitting}
              >
                {reloading ? "正在读取…" : "读取最新内容"}
              </button>
            )}
          </div>
        )}

        {status && (
          <p
            className={`status-message${
              preview ? "" : " status-message--success"
            }`}
            role="status"
          >
            {status}
          </p>
        )}

        {!preview?.confirmationRequired && (
          <div className="event-edit__actions">
            <button
              className="button button--primary"
              type="submit"
              disabled={submitting || staleDraft}
            >
              {submitting ? "正在检查影响…" : "保存修订"}
            </button>
            <button
              className="button button--quiet"
              type="button"
              onClick={onCancel}
              disabled={submitting}
            >
              取消
            </button>
          </div>
        )}
      </form>
    </section>
  );
}
