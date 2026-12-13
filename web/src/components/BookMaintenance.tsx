import {
  type FormEvent,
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

    return `无法删除分支：${error.message}`;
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
  const [title, setTitle] = useState(book.title);
  const [description, setDescription] = useState(book.description);
  const [visibility, setVisibility] = useState<"private" | "public">(
    book.visibility === "public" ? "public" : "private",
  );
  const [titleError, setTitleError] = useState<string | null>(null);
  const [requestError, setRequestError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [canReload, setCanReload] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [reloading, setReloading] = useState(false);

  const titleId = `${baseId}-book-title`;
  const descriptionId = `${baseId}-book-description`;
  const visibilityId = `${baseId}-book-visibility`;
  const titleErrorId = `${baseId}-book-title-error`;

  async function handleSubmit(
    event: FormEvent<HTMLFormElement>,
  ): Promise<void> {
    event.preventDefault();

    if (submitRef.current) {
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
      const result = await updateBook(book.id, {
        title: title.trim(),
        description: description.trim(),
        visibility,
        expectedRevision,
      });
      await onSaved(result);
      setStatus("史书信息已保存。");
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
      setStatus("已读取最新版本。草稿仍在，可以再次保存。");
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
          disabled={submitting}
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
  const [name, setName] = useState(branch.name);
  const [hypothesis, setHypothesis] = useState(
    branch.baseline ? "" : branch.hypothesis,
  );
  const [nameError, setNameError] = useState<string | null>(null);
  const [requestError, setRequestError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [canReload, setCanReload] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [reloading, setReloading] = useState(false);

  const nameId = `${baseId}-branch-name`;
  const hypothesisId = `${baseId}-branch-hypothesis`;
  const nameErrorId = `${baseId}-branch-name-error`;

  async function handleSubmit(
    event: FormEvent<HTMLFormElement>,
  ): Promise<void> {
    event.preventDefault();

    if (submitRef.current) {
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
      const result = await updateBranch(bookId, branch.id, {
        name: name.trim(),
        hypothesis: branch.baseline ? "" : hypothesis.trim(),
        expectedRevision,
        expectedHeadId: branch.headEventId,
      });
      await onSaved(result);
      setStatus("分支信息已保存。");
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
      setStatus("已读取最新版本。草稿仍在，可以再次保存。");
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
          disabled={submitting}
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
        <h3 id={`${baseId}-heading`}>导入与导出</h3>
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
  const [branchConfirm, setBranchConfirm] = useState(false);
  const [bookConfirm, setBookConfirm] = useState(false);
  const [deleting, setDeleting] = useState<"branch" | "book" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [canReload, setCanReload] = useState(false);
  const [reloading, setReloading] = useState(false);

  const branchDialogTitleId = `${baseId}-branch-delete-title`;
  const branchDialogDescriptionId = `${baseId}-branch-delete-description`;
  const bookDialogTitleId = `${baseId}-book-delete-title`;
  const bookDialogDescriptionId = `${baseId}-book-delete-description`;

  async function removeBranch(): Promise<void> {
    if (deleting) {
      return;
    }

    setDeleting("branch");
    setError(null);
    setCanReload(false);

    try {
      await deleteBranch(book.id, branch.id, {
        confirm: true,
        expectedRevision: book.revision,
        expectedHeadId: branch.headEventId,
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
    if (deleting) {
      return;
    }

    setDeleting("book");
    setError(null);
    setCanReload(false);

    try {
      await deleteBook(book.id, {
        confirm: true,
        expectedRevision: book.revision,
      });
      await onBookDeleted();
    } catch (requestError) {
      setError(getRequestErrorMessage(requestError));
      setCanReload(isConflict(requestError));
    } finally {
      setDeleting(null);
    }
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
                disabled={deleting !== null}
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
                disabled={deleting !== null}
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
          key={`delete-${book.revision}-${branch.id}`}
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
