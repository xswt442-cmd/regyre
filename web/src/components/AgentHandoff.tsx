import {
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import {
  fetchBranch,
  getRequestErrorMessage,
  type Branch,
  type BranchDetail,
  type ChronicleEvent,
} from "../lib/books";
import {
  AppLink,
  bookPath,
} from "../lib/routing";
import "../styles/agent-handoff.css";

interface AgentHandoffProps {
  bookId: string;
  bookTitle: string;
  branch: Branch;
  revision: number;
  selectedEvent: ChronicleEvent | null;
  headEvent: ChronicleEvent | null;
  defaultOpen?: boolean;
  onOpenNewHead?: (detail: BranchDetail) => void;
}

interface HandoffState {
  bookId: string;
  branchId: string;
  branchName: string;
  revision: number;
  headEventId: string | null;
  selectedEventId: string | null;
}

interface HandoffPreview extends HandoffState {
  instruction: string;
}

function eventTitle(event: ChronicleEvent | null): string {
  return event?.title.trim() || "未命名事件";
}

function branchName(branch: Branch): string {
  return branch.name.trim() || "未命名分支";
}

function handoffState(
  bookId: string,
  branch: Branch,
  revision: number,
  selectedEvent: ChronicleEvent | null,
): HandoffState {
  return {
    bookId,
    branchId: branch.id,
    branchName: branchName(branch),
    revision,
    headEventId: branch.headEventId,
    selectedEventId: selectedEvent?.id ?? null,
  };
}

function staleReason(
  preview: HandoffState,
  current: HandoffState,
): string | null {
  if (preview.bookId !== current.bookId) {
    return "史书已变化";
  }

  if (preview.branchId !== current.branchId) {
    return "当前分支已变化";
  }

  if (preview.branchName !== current.branchName) {
    return "目标分支名称已变化";
  }

  if (preview.revision !== current.revision) {
    return "内容版本已变化";
  }

  if (preview.headEventId !== current.headEventId) {
    return "当前分支末尾已变化";
  }

  if (preview.selectedEventId !== current.selectedEventId) {
    return "用户选中事件已变化";
  }

  return null;
}

function buildInstruction(
  bookId: string,
  bookTitle: string,
  branch: Branch,
  revision: number,
  selectedEvent: ChronicleEvent | null,
): HandoffPreview {
  const state = handoffState(bookId, branch, revision, selectedEvent);
  const serviceUrl = new URL("/mcp", window.location.origin).toString();
  const selectedEventId = selectedEvent?.id ?? null;
  const readerEventId = selectedEventId ?? branch.headEventId;
  const readerUrl = new URL(
    bookPath(bookId, branch.id, readerEventId),
    window.location.origin,
  ).toString();
  const expectedHead = branch.headEventId
    ? branch.headEventId
    : "null（空基线）";
  const expectedRevision = revision;
  const selectedContext = selectedEventId
    ? `${selectedEventId}《${eventTitle(selectedEvent)}》`
    : "未选择（回链指向当前末尾）";
  const readInput = selectedEventId
    ? `{ bookId, branchId, expectedRevision: ${expectedRevision}, eventId: ${selectedEventId} }`
    : `{ bookId, branchId, expectedRevision: ${expectedRevision} }`;
  const instruction = [
    "使用已配置凭据的 regyre MCP 继续这条史书分支。",
    `服务入口：${serviceUrl}`,
    `史书：${bookTitle.trim() || "未命名史书"}（bookId: ${bookId}）`,
    `目标分支：${branchName(branch)}（branchId: ${branch.id}）`,
    `生成时内容版本：${expectedRevision}`,
    `生成时预期末尾：${expectedHead}`,
    `用户选中事件：${selectedContext}`,
    `交接回链：${readerUrl}`,
    `先调用 read_context ${readInput}，核对 revision、activeHypotheses 与 branch.headEventId；需要时用返回的 snapshotHeadId、nextAfterEventId 和同一 expectedRevision 翻页。`,
    "仅当返回的 revision 与生成时内容版本一致、branch.headEventId 与生成时预期末尾一致，且用户已给出续写内容后，调用 append_events，并沿用上面的 bookId、branchId、expectedRevision、expectedHeadId。网络重试必须复用同一 operationId 和完全相同的事件参数。",
    "版本或末尾已变时停止追加，返回新增上下文、currentRevision 与 currentHeadId，由用户决定是否基于最新内容重新生成交接。",
    "选中事件只用于阅读上下文。若要改变该事件之后的历史，先在界面从此事件分叉，再把新分支交给 Agent。",
  ].join("\n");

  return {
    ...state,
    instruction,
  };
}

export default function AgentHandoff({
  bookId,
  bookTitle,
  branch,
  revision,
  selectedEvent,
  headEvent,
  defaultOpen = false,
  onOpenNewHead,
}: AgentHandoffProps) {
  const baseId = useId();
  const manualCopyRef = useRef<HTMLTextAreaElement>(null);
  const [open, setOpen] = useState(defaultOpen);
  const [preview, setPreview] = useState<(HandoffPreview & {
    source: HandoffState;
    detail: BranchDetail;
  }) | null>(null);
  const request = useRef<AbortController | null>(null);
  const autoTriggered = useRef(false);
  useEffect(() => {
    void bookId;
    void branch.id;
    return () => {
      request.current?.abort();
      setPreview(null);
      setManualCopy(false);
    };
  }, [bookId, branch.id]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: auto-preview runs only when defaultOpen transitions to true
  useEffect(() => {
    if (defaultOpen && !autoTriggered.current) {
      autoTriggered.current = true;
      void updatePreview();
    }
    return () => {
      request.current?.abort();
      autoTriggered.current = false;
    };
  }, [defaultOpen]);
  const [status, setStatus] = useState(
    "打开后按当前选中事件和分支末尾生成预览。",
  );
  const [manualCopy, setManualCopy] = useState(false);
  const current = handoffState(bookId, branch, revision, selectedEvent);
  const currentRef = useRef(current);
  currentRef.current = current;
  const stale = preview ? staleReason(preview.source, current) : null;
  const panelId = `${baseId}-panel`;
  const titleId = `${baseId}-title`;
  const statusId = `${baseId}-status`;
  const manualCopyId = `${baseId}-manual-copy`;
  const selectedTitle = eventTitle(selectedEvent);
  const fresh = preview && !stale ? preview.detail : null;
  const headId = fresh ? fresh.branch.headEventId : branch.headEventId;
  const head = fresh ? fresh.events.find(event => event.id === headId) ?? null : headEvent;
  const headTitle = eventTitle(head);
  const selectedReaderPath = bookPath(
    bookId,
    branch.id,
    selectedEvent?.id ?? headId,
  );
  const headReaderPath = headId
    ? bookPath(bookId, branch.id, headId)
    : null;
  const selectedIsHead =
    selectedEvent?.id !== undefined &&
    selectedEvent.id === headId;
  const liveMessage = stale
    ? `交接预览已失效：${stale}。请更新预览后再复制。`
    : status;

  async function updatePreview(): Promise<void> {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setPreview(null);
    setManualCopy(false);
    setStatus("正在读取当前分支末尾…");
    try {
      const detail = await fetchBranch(bookId, branch.id, controller.signal);
      if (controller.signal.aborted) return;
      const next = buildInstruction(
        bookId,
        bookTitle,
        detail.branch,
        detail.revision,
        selectedEvent,
      );
      setPreview({
        ...next,
        source: current,
        detail,
      });
      setStatus(next.headEventId
        ? `已生成交接预览，预期末尾为 ${next.headEventId}。`
        : "已生成交接预览，预期末尾为空基线（null）。");
    } catch (error) {
      if (!controller.signal.aborted) setStatus(getRequestErrorMessage(error));
    }
  }

  function togglePanel(): void {
    if (open) {
      request.current?.abort();
      setOpen(false);
      return;
    }

    updatePreview();
    setOpen(true);
  }

  async function copyInstruction(): Promise<void> {
    if (!preview) {
      return;
    }

    const beforeCopyStale = staleReason(preview.source, currentRef.current);
    if (beforeCopyStale) {
      setStatus(`交接预览已失效：${beforeCopyStale}。请更新预览。`);
      return;
    }

    try {
      await navigator.clipboard.writeText(preview.instruction);
      const afterCopyStale = staleReason(preview.source, currentRef.current);
      setManualCopy(false);
      setStatus(
        afterCopyStale
          ? `指令已复制，但${afterCopyStale}。请更新预览后再交接。`
          : "交接指令已复制。",
      );
    } catch (error) {
      if (!(error instanceof DOMException) && !(error instanceof TypeError)) {
        throw error;
      }

      setManualCopy(true);
      setStatus("无法自动复制。请在手动复制框中全选后复制。");
      window.requestAnimationFrame(() => {
        manualCopyRef.current?.focus();
        manualCopyRef.current?.select();
      });
    }
  }

  return (
    <section
      className={`agent-handoff${open ? " agent-handoff--open" : ""}`}
      aria-labelledby={titleId}
    >
      <header className="agent-handoff__header">
        <div>
          <h2 id={titleId}>交给 Agent 续写</h2>
          <p>生成可预览、可复制的当前分支 MCP 交接指令。</p>
        </div>
        <button
          className="button button--secondary"
          type="button"
          onClick={togglePanel}
          aria-expanded={open}
          aria-controls={open ? panelId : undefined}
        >
          {open ? "收起" : "生成交接"}
        </button>
      </header>

      {open && (
        <div className="agent-handoff__panel" id={panelId}>
          <dl className="agent-handoff__facts">
            <div>
              <dt>用户选中事件</dt>
              <dd>
                {selectedEvent ? (
                  <>
                    <AppLink href={selectedReaderPath}>
                      《{selectedTitle}》
                    </AppLink>
                    <code>{selectedEvent.id}</code>
                  </>
                ) : (
                  <span>未选择</span>
                )}
              </dd>
            </div>
            <div>
              <dt>当前分支末尾</dt>
              <dd>
                {headId ? (
                  <>
                    <AppLink
                      href={headReaderPath ?? selectedReaderPath}
                      onClick={(event) => {
                        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                        if (fresh && headId !== branch.headEventId) onOpenNewHead?.(fresh);
                      }}
                    >
                      《{headTitle}》
                    </AppLink>
                    <code>{headId}</code>
                  </>
                ) : (
                  <>
                    <span>空基线，没有末尾事件</span>
                    <code>null</code>
                  </>
                )}
              </dd>
            </div>
            <div>
              <dt>内容版本</dt>
              <dd>
                <code>{fresh ? fresh.revision : revision}</code>
              </dd>
            </div>
          </dl>

          <p className="agent-handoff__meaning">
            {selectedIsHead
              ? "选中事件就是当前末尾，交接将从这里继续。"
              : selectedEvent
                ? "选中事件只决定阅读与回链位置，交接仍续写当前分支末尾。若要改变该旧事件后的历史，请先从此事件分叉，再把新分支交给 Agent。"
                : "尚未选择事件。交接会从当前分支末尾继续，回链也指向该末尾。"}
          </p>

          {!preview && (
            <button className="button button--secondary" type="button" onClick={updatePreview}>
              更新预览
            </button>
          )}
          {preview && (
            <>
              <div className="agent-handoff__preview-heading">
                <h3>交接预览</h3>
                <p>末尾 ID 与选中事件 ID 均已固定在此预览中。</p>
              </div>
              {/* biome-ignore lint/a11y/useSemanticElements: preformatted instruction text uses region label for screen readers */}
              <pre
                className="agent-handoff__preview"
                role="region"
                aria-label="Agent 交接指令预览"
              >
                {preview.instruction}
              </pre>

              <div className="agent-handoff__actions">
                <button
                  className="button button--primary"
                  type="button"
                  onClick={copyInstruction}
                  disabled={Boolean(stale)}
                  aria-describedby={statusId}
                >
                  复制交接指令
                </button>
                <button
                  className="button button--secondary"
                  type="button"
                  onClick={updatePreview}
                >
                  更新预览
                </button>
              </div>
            </>
          )}

          <p
            className={`agent-handoff__status${
              stale ? " agent-handoff__status--stale" : ""
            }`}
            id={statusId}
            role="status"
            aria-live="polite"
            aria-atomic="true"
          >
            {liveMessage}
          </p>

          {manualCopy && preview && !stale && (
            <div className="field agent-handoff__manual">
              <label htmlFor={manualCopyId}>手动复制交接指令</label>
              <textarea
                ref={manualCopyRef}
                className="textarea"
                id={manualCopyId}
                value={preview.instruction}
                readOnly
                rows={10}
                spellCheck={false}
              />
            </div>
          )}
        </div>
      )}
    </section>
  );
}
