import {
  type FormEvent,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  getRequestErrorMessage,
  updateBranch,
  type Branch,
} from "../../lib/books";
import { useDraftSnapshot } from "../../lib/useDraftSnapshot";
import { isConflict, type MutationFormProps } from "./helpers";

interface BranchEditFormProps extends MutationFormProps {
  bookId: string;
  branch: Branch;
}

export default function BranchEditForm({
  bookId,
  branch,
  expectedRevision,
  onReload,
  onSaved,
}: BranchEditFormProps) {
  const baseId = useId();
  const submitRef = useRef(false);
  const currentHypothesis = branch.baseline ? "" : branch.hypothesis;
  const [name, setName] = useState(branch.name);
  const [hypothesis, setHypothesis] = useState(currentHypothesis);
  const [nameError, setNameError] = useState<string | null>(null);
  const [requestError, setRequestError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [canReload, setCanReload] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [reloading, setReloading] = useState(false);

  const latestSnapshot = useMemo(
    () => ({
      revision: expectedRevision,
      headEventId: branch.headEventId,
      name: branch.name,
      hypothesis: currentHypothesis,
    }),
    [expectedRevision, branch.headEventId, branch.name, currentHypothesis],
  );
  const { snapshot, setSnapshot, staleDraft } = useDraftSnapshot({
    latest: latestSnapshot,
    isDirty: (snap) => name !== snap.name || hypothesis !== snap.hypothesis,
    isEqual: (left, right) =>
      left.revision === right.revision &&
      left.headEventId === right.headEventId &&
      left.name === right.name &&
      left.hypothesis === right.hypothesis,
    canSync: (current, latest) => latest.revision >= current.revision,
    onSync: (next) => {
      setName(next.name);
      setHypothesis(next.hypothesis);
      setNameError(null);
      setRequestError(null);
      setCanReload(false);
    },
  });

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
      setName(nextName);
      setHypothesis(nextHypothesis);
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
        setStatus(
          `分支信息已保存，但刷新当前视图失败。${getRequestErrorMessage(refreshError)}`,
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
