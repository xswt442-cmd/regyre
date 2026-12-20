import {
  type FormEvent,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import {
  ApiError,
  deleteBook,
  deleteBranch,
  exportBook,
  getRequestErrorMessage,
  updateBook,
  updateBranch,
  type BookDetail,
  type Branch,
  type MutationResult,
} from "../lib/books";
import "../styles/maintenance.css";

interface BookMaintenanceProps {
  book: BookDetail;
  branch: Branch;
  onClose: () => void;
  onReload: () => Promise<void>;
  onBranchDeleted: () => Promise<void>;
  onBookDeleted: () => Promise<void>;
}

interface MutationFormProps {
  expectedRevision: number;
  onReload: () => Promise<void>;
  onSaved: (result: MutationResult) => Promise<void>;
}

function isConflict(error: unknown): boolean {
  return error instanceof ApiError && error.code === "conflict";
}

function branchDeleteError(error: unknown): string {
  if (
    error instanceof ApiError &&
    error.code === "conflict"
  ) {
    const message = error.message.toLowerCase();

    if (
      message.includes("dependent child") ||
      message.includes("child branches") ||
      message.includes("sub-branch")
    ) {
      return "无法删除分支：该分支仍有子分支依赖，请先删除或迁移子分支。";
    }

    if (
      error.message.trim() &&
      !error.message.includes("history changed") &&
      error.message !== "branch head conflict"
    ) {
      return `无法删除分支：${error.message}`;
    }

    return getRequestErrorMessage(error);
  }

  return getRequestErrorMessage(error);
}

function isDependencyConflict(error: unknown): boolean {
  if (!(error instanceof ApiError)) {
    return false;
  }

  const message = error.message.toLowerCase();
  return (
    message.includes("dependent child") ||
    message.includes("child branches") ||
    message.includes("sub-branch")
  );
}

function safeFileStem(title: string): string {
  const invalidFilenameCharacters = '<>:"/\\|?*';
  const stem = Array.from(title.trim(), (character) => {
    const codePoint = character.codePointAt(0) ?? 0;
    return codePoint < 32 || invalidFilenameCharacters.includes(character)
      ? "-"
      : character;
  })
    .join("")
    .replace(/\s+/g, " ")
    .replace(/[. ]+$/g, "")
    .slice(0, 80);

  return stem || "regyre-book";
}

function downloadText(
  content: string,
  contentType: string,
  filename: string,
): void {
  const blob = new Blob([content], { type: contentType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

interface BookEditFormProps extends MutationFormProps {
  book: BookDetail;
}

function BookEditForm({
  book,
  expectedRevision,
  onReload,
  onSaved,
}: BookEditFormProps) {
  const baseId = useId();
  const submitRef = useRef(false);
  const currentVisibility: "private" | "public" =
    book.visibility === "public" ? "public" : "private";
  const [snapshot, setSnapshot] = useState(() => ({
    revision: expectedRevision,
    title: book.title,
    description: book.description,
    visibility: currentVisibility,
  }));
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

  const isDirty =
    title !== snapshot.title ||
    description !== snapshot.description ||
    visibility !== snapshot.visibility;
  const externallyChanged =
    expectedRevision !== snapshot.revision ||
    book.title !== snapshot.title ||
    book.description !== snapshot.description ||
    currentVisibility !== snapshot.visibility;
  const staleDraft = isDirty && externallyChanged;

  // biome-ignore lint/correctness/useExhaustiveDependencies: snapshot.revision is read inside guard to prevent rolling back newer local saves
  useEffect(() => {
    if (!isDirty && externallyChanged && expectedRevision >= snapshot.revision) {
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
    }
  }, [
    isDirty,
    externallyChanged,
    expectedRevision,
    book.title,
    book.description,
    currentVisibility,
  ]);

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
        setStatus(`史书信息已保存，但刷新当前视图失败。${getRequestErrorMessage(refreshError)}`);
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

interface BranchEditFormProps extends MutationFormProps {
  bookId: string;
  branch: Branch;
}

function BranchEditForm({
  bookId,
  branch,
  expectedRevision,
  onReload,
  onSaved,
}: BranchEditFormProps) {
  const baseId = useId();
  const submitRef = useRef(false);
  const currentHypothesis = branch.baseline ? "" : branch.hypothesis;
  const [snapshot, setSnapshot] = useState(() => ({
    revision: expectedRevision,
    headEventId: branch.headEventId,
    name: branch.name,
    hypothesis: currentHypothesis,
  }));
  const [name, setName] = useState(branch.name);
  const [hypothesis, setHypothesis] = useState(currentHypothesis);
  const [nameError, setNameError] = useState<string | null>(null);
  const [requestError, setRequestError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [canReload, setCanReload] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [reloading, setReloading] = useState(false);

  const isDirty =
    name !== snapshot.name || hypothesis !== snapshot.hypothesis;
  const externallyChanged =
    expectedRevision !== snapshot.revision ||
    branch.headEventId !== snapshot.headEventId ||
    branch.name !== snapshot.name ||
    currentHypothesis !== snapshot.hypothesis;
  const staleDraft = isDirty && externallyChanged;

  // biome-ignore lint/correctness/useExhaustiveDependencies: snapshot.revision is read inside guard to prevent rolling back newer local saves
  useEffect(() => {
    if (!isDirty && externallyChanged && expectedRevision >= snapshot.revision) {
      setName(branch.name);
      setHypothesis(currentHypothesis);
      setSnapshot({
        revision: expectedRevision,
        headEventId: branch.headEventId,
        name: branch.name,
        hypothesis: currentHypothesis,
      });
      setNameError(null);
      setRequestError(null);
      setCanReload(false);
    }
  }, [
    isDirty,
    externallyChanged,
    expectedRevision,
    branch.headEventId,
    branch.name,
    currentHypothesis,
  ]);

  const nameId = `${baseId}-branch-name`;
  const hypothesisId = `${baseId}-branch-hypothesis`;
  const nameErrorId = `${baseId}-branch-name-error`;

  function applyLatestBranch(): void {
    setName(branch.name);
    setHypothesis(currentHypothesis);
    setSnapshot({
      revision: expectedRevision,
      headEventId: branch.headEventId,
      name: branch.name,
      hypothesis: currentHypothesis,
    });
    setNameError(null);
    setRequestError(null);
    setCanReload(false);
    setStatus("已同步最新分支信息，可在此基础上继续修改。");
  }

  function confirmDraftOnLatestBranch(): void {
    setSnapshot({
      revision: expectedRevision,
      headEventId: branch.headEventId,
      name: branch.name,
      hypothesis: currentHypothesis,
    });
    setRequestError(null);
    setCanReload(false);
    setStatus("已确认基于最新分支版本保留当前草稿，可以保存。");
  }

  async function handleSubmit(
    event: FormEvent<HTMLFormElement>,
  ): Promise<void> {
    event.preventDefault();

    if (submitRef.current || staleDraft) {
      return;
    }

    if (!name.trim()) {
      setNameError("请填写分支名称。");
      setRequestError(null);
      setStatus(null);
      return;
    }

    submitRef.current = true;
    setSubmitting(true);
    setNameError(null);
    setRequestError(null);
    setStatus(null);
    setCanReload(false);

    try {
      const nextName = name.trim();
      const nextHypothesis = branch.baseline ? "" : hypothesis.trim();
      const result = await updateBranch(bookId, branch.id, {
        name: nextName,
        hypothesis: nextHypothesis,
        expectedRevision: snapshot.revision,
        expectedHeadId: snapshot.headEventId,
      });
      setSnapshot({
        revision: result.revision,
        headEventId: snapshot.headEventId,
        name: nextName,
        hypothesis: nextHypothesis,
      });
      try {
        await onSaved(result);
        setStatus("分支信息已保存。");
      } catch (refreshError) {
        setStatus(`分支信息已保存，但刷新当前视图失败。${getRequestErrorMessage(refreshError)}`);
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
        <h3 id={`${baseId}-heading`}>当前分支</h3>
        <span>{branch.baseline ? "基线" : "推演"}</span>
      </header>
      <form
        className="maintenance-form"
        onSubmit={handleSubmit}
        aria-busy={submitting}
        noValidate
      >
        <div className="field">
          <label htmlFor={nameId}>分支名称</label>
          <input
            className="input"
            id={nameId}
            value={name}
            onChange={(event) => {
              setName(event.target.value);
              setNameError(null);
              setRequestError(null);
              setStatus(null);
            }}
            aria-invalid={Boolean(nameError)}
            aria-describedby={nameError ? nameErrorId : undefined}
            autoComplete="off"
            disabled={submitting}
          />
          {nameError && (
            <p className="field-error" id={nameErrorId}>
              {nameError}
            </p>
          )}
        </div>
        {!branch.baseline && (
          <div className="field">
            <label htmlFor={hypothesisId}>分支假设</label>
            <textarea
              className="textarea textarea--short"
              id={hypothesisId}
              value={hypothesis}
              onChange={(event) => {
                setHypothesis(event.target.value);
                setRequestError(null);
                setStatus(null);
              }}
              rows={4}
              disabled={submitting}
            />
          </div>
        )}
        {staleDraft && (
          <div className="status-message status-message--error" role="alert">
            <p>
              当前分支在编辑后已从外部更新（草稿基于版本 {snapshot.revision}，最新为版本{" "}
              {expectedRevision}，最新名称“{branch.name.trim() || "未命名分支"}”）。请先同步或确认保留草稿后再保存。
            </p>
            <div className="maintenance-actions">
              <button
                className="button button--secondary"
                type="button"
                onClick={applyLatestBranch}
                disabled={submitting}
              >
                载入最新分支信息
              </button>
              <button
                className="button button--quiet"
                type="button"
                onClick={confirmDraftOnLatestBranch}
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
          {submitting ? "正在保存…" : "保存分支"}
        </button>
      </form>
    </section>
  );
}

interface ExportCardProps {
  book: BookDetail;
}

function ExportCard({ book }: ExportCardProps) {
  const baseId = useId();
  const [exporting, setExporting] = useState<"json" | "markdown" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  async function download(format: "json" | "markdown"): Promise<void> {
    if (exporting) {
      return;
    }

    setExporting(format);
    setError(null);
    setStatus(null);

    try {
      const result = await exportBook(book.id, format);
      const extension = format === "json" ? "json" : "md";
      downloadText(
        result.content,
        result.contentType,
        `${safeFileStem(book.title)}.${extension}`,
      );
      setStatus(format === "json" ? "JSON 已下载。" : "Markdown 已下载。");
    } catch (requestError) {
      setError(getRequestErrorMessage(requestError));
    } finally {
      setExporting(null);
    }
  }

  return (
    <section className="maintenance-card" aria-labelledby={`${baseId}-heading`}>
      <header className="maintenance-card__header">
        <h3 id={`${baseId}-heading`}>导出</h3>
        <span>单书快照</span>
      </header>
      <p className="maintenance-card__copy">
        JSON 保留分支、前驱、事件、来源与显式因果边。Markdown 适合归档和阅读。
      </p>
      <div className="maintenance-actions">
        <button
          className="button button--secondary"
          type="button"
          onClick={() => void download("json")}
          disabled={exporting !== null}
        >
          {exporting === "json" ? "正在导出…" : "导出 JSON"}
        </button>
        <button
          className="button button--secondary"
          type="button"
          onClick={() => void download("markdown")}
          disabled={exporting !== null}
        >
          {exporting === "markdown" ? "正在导出…" : "导出 Markdown"}
        </button>
      </div>

      {error && (
        <p className="status-message status-message--error" role="alert">
          {error}
        </p>
      )}
      {status && (
        <p className="status-message status-message--success" role="status">
          {status}
        </p>
      )}
    </section>
  );
}

interface DeleteCardProps {
  book: BookDetail;
  branch: Branch;
  onReload: () => Promise<void>;
  onBranchDeleted: () => Promise<void>;
  onBookDeleted: () => Promise<void>;
}

function DeleteCard({
  book,
  branch,
  onReload,
  onBranchDeleted,
  onBookDeleted,
}: DeleteCardProps) {
  const baseId = useId();
  const [snapshot, setSnapshot] = useState(() => ({
    revision: book.revision,
    changeVersion: book.changeVersion,
    title: book.title,
    branchId: branch.id,
    branchHeadId: branch.headEventId,
  }));
  const [branchConfirm, setBranchConfirm] = useState(false);
  const [bookConfirm, setBookConfirm] = useState(false);
  const [deleting, setDeleting] = useState<"branch" | "book" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [canReload, setCanReload] = useState(false);
  const [reloading, setReloading] = useState(false);

  const staleDeleteConfirm =
    (branchConfirm || bookConfirm) &&
    (book.revision !== snapshot.revision ||
      book.changeVersion !== snapshot.changeVersion ||
      book.title !== snapshot.title ||
      branch.id !== snapshot.branchId ||
      branch.headEventId !== snapshot.branchHeadId);

  useEffect(() => {
    if (!branchConfirm && !bookConfirm) {
      setSnapshot({
        revision: book.revision,
        changeVersion: book.changeVersion,
        title: book.title,
        branchId: branch.id,
        branchHeadId: branch.headEventId,
      });
    }
  }, [
    branchConfirm,
    bookConfirm,
    book.revision,
    book.changeVersion,
    book.title,
    branch.id,
    branch.headEventId,
  ]);

  const branchDialogTitleId = `${baseId}-branch-delete-title`;
  const branchDialogDescriptionId = `${baseId}-branch-delete-description`;
  const bookDialogTitleId = `${baseId}-book-delete-title`;
  const bookDialogDescriptionId = `${baseId}-book-delete-description`;

  async function removeBranch(): Promise<void> {
    if (deleting || staleDeleteConfirm) {
      return;
    }

    setDeleting("branch");
    setError(null);
    setCanReload(false);

    try {
      await deleteBranch(book.id, branch.id, {
        confirm: true,
        expectedRevision: snapshot.revision,
        expectedHeadId: snapshot.branchHeadId,
      });
      await onBranchDeleted();
    } catch (requestError) {
      setError(branchDeleteError(requestError));
      setCanReload(
        isConflict(requestError) && !isDependencyConflict(requestError),
      );
    } finally {
      setDeleting(null);
    }
  }

  async function removeBook(): Promise<void> {
    if (deleting || staleDeleteConfirm) {
      return;
    }

    setDeleting("book");
    setError(null);
    setCanReload(false);

    try {
      await deleteBook(book.id, {
        confirm: true,
        expectedRevision: snapshot.revision,
        expectedChangeVersion: snapshot.changeVersion,
      });
      await onBookDeleted();
    } catch (requestError) {
      setError(getRequestErrorMessage(requestError));
      setCanReload(isConflict(requestError));
    } finally {
      setDeleting(null);
    }
  }

  function resetToLatestConfirmState(): void {
    setSnapshot({
      revision: book.revision,
      changeVersion: book.changeVersion,
      title: book.title,
      branchId: branch.id,
      branchHeadId: branch.headEventId,
    });
    setBranchConfirm(false);
    setBookConfirm(false);
    setError(null);
    setCanReload(false);
  }

  async function reloadVersion(): Promise<void> {
    if (reloading) {
      return;
    }

    setReloading(true);
    setError(null);

    try {
      await onReload();
      setCanReload(false);
    } catch (requestError) {
      setError(getRequestErrorMessage(requestError));
    } finally {
      setReloading(false);
    }
  }

  return (
    <section
      className="maintenance-card maintenance-card--danger"
      aria-labelledby={`${baseId}-heading`}
    >
      <header className="maintenance-card__header">
        <h3 id={`${baseId}-heading`}>安全清理</h3>
        <span>不可撤销</span>
      </header>

      <div className="maintenance-danger">
        <div>
          <h4>删除当前分支</h4>
          <p>
            删除该分支及其独有事件和因果边。存在子分支依赖时，服务端会拒绝删除。
          </p>
        </div>
        {branch.baseline ? (
          <p className="maintenance-danger__note">基线分支不能删除。</p>
        ) : branchConfirm ? (
          <div
            className="maintenance-danger__confirm"
            role="alertdialog"
            aria-modal="false"
            aria-labelledby={branchDialogTitleId}
            aria-describedby={branchDialogDescriptionId}
          >
            <h5 id={branchDialogTitleId}>确认删除分支</h5>
            <p id={branchDialogDescriptionId}>
              确认删除“{branch.name.trim() || "未命名分支"}”？若存在子分支依赖，
              服务端会拒绝删除，共享祖先不会受影响。
            </p>
            <div className="maintenance-actions">
              <button
                className="button button--danger"
                type="button"
                onClick={() => void removeBranch()}
                disabled={deleting !== null || staleDeleteConfirm}
              >
                {deleting === "branch" ? "正在删除…" : "确认删除分支"}
              </button>
              <button
                className="button button--quiet"
                type="button"
                onClick={() => setBranchConfirm(false)}
                disabled={deleting !== null}
              >
                取消
              </button>
            </div>
          </div>
        ) : (
          <button
            className="button button--danger"
            type="button"
            onClick={() => {
              setBranchConfirm(true);
              setError(null);
            }}
          >
            删除当前分支
          </button>
        )}
      </div>

      <div className="maintenance-danger">
        <div>
          <h4>删除整部史书</h4>
          <p>
            会级联删除全部分支、事件、来源、因果边和操作记录。删除后书架会移除这本史书。
          </p>
        </div>
        {bookConfirm ? (
          <div
            className="maintenance-danger__confirm"
            role="alertdialog"
            aria-modal="false"
            aria-labelledby={bookDialogTitleId}
            aria-describedby={bookDialogDescriptionId}
          >
            <h5 id={bookDialogTitleId}>确认删除史书</h5>
            <p id={bookDialogDescriptionId}>
              将永久删除《{book.title}》的全部分支、事件、来源和因果关系。
            </p>
            <div className="maintenance-actions">
              <button
                className="button button--danger"
                type="button"
                onClick={() => void removeBook()}
                disabled={deleting !== null || staleDeleteConfirm}
              >
                {deleting === "book" ? "正在删除…" : "确认删除史书"}
              </button>
              <button
                className="button button--quiet"
                type="button"
                onClick={() => {
                  setBookConfirm(false);
                }}
                disabled={deleting !== null}
              >
                取消
              </button>
            </div>
          </div>
        ) : (
          <button
            className="button button--danger"
            type="button"
            onClick={() => {
              setBookConfirm(true);
              setError(null);
            }}
          >
            删除史书
          </button>
        )}
      </div>

      {staleDeleteConfirm && (
        <div className="status-message status-message--error" role="alert">
          <p>
            史书或分支状态在确认删除期间已发生变更（变更版本 {snapshot.changeVersion} →{" "}
            {book.changeVersion}）。请先重新读取最新状态再确认删除。
          </p>
          <button
            className="button button--secondary"
            type="button"
            onClick={resetToLatestConfirmState}
            disabled={deleting !== null}
          >
            同步最新状态并取消本次确认
          </button>
        </div>
      )}

      {error && (
        <div className="status-message status-message--error" role="alert">
          <p>{error}</p>
          {canReload && (
            <button
              className="button button--secondary"
              type="button"
              onClick={() => void reloadVersion()}
              disabled={reloading || deleting !== null}
            >
              {reloading ? "正在读取…" : "读取最新版本"}
            </button>
          )}
        </div>
      )}
    </section>
  );
}

export default function BookMaintenance({
  book,
  branch,
  onClose,
  onReload,
  onBranchDeleted,
  onBookDeleted,
}: BookMaintenanceProps) {
  const headingId = useId();

  async function handleSaved(_result: MutationResult): Promise<void> {
    await onReload();
  }

  return (
    <section
      className="book-maintenance"
      aria-labelledby={headingId}
    >
      <header className="book-maintenance__header">
        <div>
          <h2 id={headingId}>维护史书</h2>
          <p>
            当前内容版本 <strong>{book.revision}</strong>。所有修改都会在服务端核对版本。
          </p>
        </div>
        <button
          className="button button--quiet"
          type="button"
          onClick={onClose}
        >
          收起维护
        </button>
      </header>

      <div className="book-maintenance__grid">
        <BookEditForm
          key={`book-${book.id}`}
          book={book}
          expectedRevision={book.revision}
          onReload={onReload}
          onSaved={handleSaved}
        />
        <BranchEditForm
          key={`branch-${branch.id}`}
          bookId={book.id}
          branch={branch}
          expectedRevision={book.revision}
          onReload={onReload}
          onSaved={handleSaved}
        />
        <ExportCard book={book} />
        <DeleteCard
          key={`delete-${book.id}-${branch.id}`}
          book={book}
          branch={branch}
          onReload={onReload}
          onBranchDeleted={onBranchDeleted}
          onBookDeleted={onBookDeleted}
        />
      </div>
    </section>
  );
}
