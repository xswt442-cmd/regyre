import {
  type FormEvent,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  getRequestErrorMessage,
  updateBook,
  type BookDetail,
} from "../../lib/books";
import { useDraftSnapshot } from "../../lib/useDraftSnapshot";
import { isConflict, type MutationFormProps } from "./helpers";

interface BookEditFormProps extends MutationFormProps {
  book: BookDetail;
}

export default function BookEditForm({
  book,
  expectedRevision,
  onReload,
  onSaved,
}: BookEditFormProps) {
  const baseId = useId();
  const submitRef = useRef(false);
  const currentVisibility: "private" | "public" =
    book.visibility === "public" ? "public" : "private";
  const [title, setTitle] = useState(book.title);
  const [description, setDescription] = useState(book.description);
  const [visibility, setVisibility] = useState<"private" | "public">(
    currentVisibility,
  );
  const [titleError, setTitleError] = useState<string | null>(null);
  const [requestError, setRequestError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [canReload, setCanReload] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [reloading, setReloading] = useState(false);

  const latestSnapshot = useMemo(
    () => ({
      revision: expectedRevision,
      title: book.title,
      description: book.description,
      visibility: currentVisibility,
    }),
    [expectedRevision, book.title, book.description, currentVisibility],
  );
  const { snapshot, setSnapshot, staleDraft } = useDraftSnapshot({
    latest: latestSnapshot,
    isDirty: (snap) =>
      title !== snap.title ||
      description !== snap.description ||
      visibility !== snap.visibility,
    isEqual: (left, right) =>
      left.revision === right.revision &&
      left.title === right.title &&
      left.description === right.description &&
      left.visibility === right.visibility,
    canSync: (current, latest) => latest.revision >= current.revision,
    onSync: (next) => {
      setTitle(next.title);
      setDescription(next.description);
      setVisibility(next.visibility);
      setTitleError(null);
      setRequestError(null);
      setCanReload(false);
    },
  });

  const titleId = `${baseId}-book-title`;
  const descriptionId = `${baseId}-book-description`;
  const visibilityId = `${baseId}-book-visibility`;
  const titleErrorId = `${baseId}-book-title-error`;

  function applyLatestBook(): void {
    setTitle(book.title);
    setDescription(book.description);
    setVisibility(currentVisibility);
    setSnapshot({
      revision: expectedRevision,
      title: book.title,
      description: book.description,
      visibility: currentVisibility,
    });
    setTitleError(null);
    setRequestError(null);
    setCanReload(false);
    setStatus("已同步最新史书信息，可在此基础上继续修改。");
  }

  function confirmDraftOnLatestBook(): void {
    setSnapshot({
      revision: expectedRevision,
      title: book.title,
      description: book.description,
      visibility: currentVisibility,
    });
    setRequestError(null);
    setCanReload(false);
    setStatus("已确认基于最新史书版本保留当前草稿，可以保存。");
  }

  async function handleSubmit(
    event: FormEvent<HTMLFormElement>,
  ): Promise<void> {
    event.preventDefault();

    if (submitRef.current || staleDraft) {
      return;
    }

    if (!title.trim()) {
      setTitleError("请填写史书标题。");
      setRequestError(null);
      setStatus(null);
      return;
    }

    submitRef.current = true;
    setSubmitting(true);
    setTitleError(null);
    setRequestError(null);
    setStatus(null);
    setCanReload(false);

    try {
      const nextTitle = title.trim();
      const nextDescription = description.trim();
      const result = await updateBook(book.id, {
        title: nextTitle,
        description: nextDescription,
        visibility,
        expectedRevision: snapshot.revision,
      });
      setTitle(nextTitle);
      setDescription(nextDescription);
      setSnapshot({
        revision: result.revision,
        title: nextTitle,
        description: nextDescription,
        visibility,
      });
      try {
        await onSaved(result);
        setStatus("史书信息已保存。");
      } catch (refreshError) {
        setStatus(
          `史书信息已保存，但刷新当前视图失败。${getRequestErrorMessage(refreshError)}`,
        );
        setCanReload(true);
      }
    } catch (error) {
      setRequestError(getRequestErrorMessage(error));
      setCanReload(isConflict(error));
    } finally {
      submitRef.current = false;
      setSubmitting(false);
    }
  }

  async function reloadVersion(): Promise<void> {
    if (reloading) {
      return;
    }

    setReloading(true);
    setRequestError(null);

    try {
      await onReload();
      setCanReload(false);
    } catch (error) {
      setRequestError(getRequestErrorMessage(error));
    } finally {
      setReloading(false);
    }
  }

  return (
    <section className="maintenance-card" aria-labelledby={`${baseId}-heading`}>
      <header className="maintenance-card__header">
        <h3 id={`${baseId}-heading`}>史书信息</h3>
        <span>版本 {expectedRevision}</span>
      </header>
      <form
        className="maintenance-form"
        onSubmit={handleSubmit}
        aria-busy={submitting}
        noValidate
      >
        <div className="field">
          <label htmlFor={titleId}>史书标题</label>
          <input
            className="input"
            id={titleId}
            value={title}
            onChange={(event) => {
              setTitle(event.target.value);
              setTitleError(null);
              setRequestError(null);
              setStatus(null);
            }}
            aria-invalid={Boolean(titleError)}
            aria-describedby={titleError ? titleErrorId : undefined}
            autoComplete="off"
            disabled={submitting}
          />
          {titleError && (
            <p className="field-error" id={titleErrorId}>
              {titleError}
            </p>
          )}
        </div>
        <div className="field">
          <label htmlFor={descriptionId}>史书介绍</label>
          <textarea
            className="textarea textarea--short"
            id={descriptionId}
            value={description}
            onChange={(event) => {
              setDescription(event.target.value);
              setRequestError(null);
              setStatus(null);
            }}
            rows={4}
            disabled={submitting}
          />
        </div>
        <div className="field">
          <label htmlFor={visibilityId}>可见性</label>
          <select
            className="input"
            id={visibilityId}
            value={visibility}
            onChange={(event) => {
              setVisibility(
                event.target.value === "public" ? "public" : "private",
              );
              setRequestError(null);
              setStatus(null);
            }}
            disabled={submitting}
          >
            <option value="private">私密（仅维护者可见）</option>
            <option value="public">公开（允许匿名只读浏览）</option>
          </select>
        </div>
        {staleDraft && (
          <div className="status-message status-message--error" role="alert">
            <p>
              史书信息在编辑后已从外部更新（草稿基于版本 {snapshot.revision}，最新为版本{" "}
              {expectedRevision}；最新可见性为{" "}
              {currentVisibility === "public" ? "公开" : "私密"}，标题《
              {book.title.trim() || "未命名史书"}》）。请先同步最新信息或确认保留当前草稿后再保存。
            </p>
            <div className="maintenance-actions">
              <button
                className="button button--secondary"
                type="button"
                onClick={applyLatestBook}
                disabled={submitting}
              >
                载入最新史书信息
              </button>
              <button
                className="button button--quiet"
                type="button"
                onClick={confirmDraftOnLatestBook}
                disabled={submitting}
              >
                确认基于最新版本保存草稿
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
                {reloading ? "正在读取…" : "读取最新版本"}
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
          className="button button--primary"
          type="submit"
          disabled={submitting || staleDraft}
        >
          {submitting ? "正在保存…" : "保存史书"}
        </button>
      </form>
    </section>
  );
}
