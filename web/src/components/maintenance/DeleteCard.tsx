import { useEffect, useId, useState } from "react";
import {
  deleteBook,
  deleteBranch,
  getRequestErrorMessage,
  type BookDetail,
  type Branch,
} from "../../lib/books";
import {
  branchDeleteError,
  isConflict,
  isDependencyConflict,
} from "./helpers";

interface DeleteCardProps {
  book: BookDetail;
  branch: Branch;
  onReload: () => Promise<void>;
  onBranchDeleted: () => Promise<void>;
  onBookDeleted: () => Promise<void>;
}

export default function DeleteCard({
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
