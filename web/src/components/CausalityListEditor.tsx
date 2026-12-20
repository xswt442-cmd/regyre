import type { ChronicleEvent } from "../lib/books";
import { eventTitle } from "../lib/format";

export interface CausalDraft {
  key: string;
  sourceRef: string;
  targetKey: string;
  explanation: string;
}

export interface CausalFieldErrors {
  source?: string;
  target?: string;
  explanation?: string;
}

interface BatchEventOption {
  key: string;
  title: string;
}

interface CausalityListEditorProps {
  baseId: string;
  draft: BatchEventOption[];
  visibleEvents: ChronicleEvent[];
  causalityDraft: CausalDraft[];
  errors: Record<string, CausalFieldErrors>;
  disabled: boolean;
  onAdd: () => void;
  onUpdate: (
    edgeKey: string,
    patch: Partial<
      Pick<CausalDraft, "sourceRef" | "targetKey" | "explanation">
    >,
  ) => void;
  onRemove: (edgeKey: string) => void;
}

export default function CausalityListEditor({
  baseId,
  draft,
  visibleEvents,
  causalityDraft,
  errors,
  disabled,
  onAdd,
  onUpdate,
  onRemove,
}: CausalityListEditorProps) {
  return (
    <section
      className="causality-editor"
      aria-labelledby={`${baseId}-causality-title`}
    >
      <header className="causality-editor__header">
        <h3 id={`${baseId}-causality-title`}>因果关系</h3>
        <button
          className="text-button"
          type="button"
          onClick={onAdd}
          disabled={disabled}
        >
          添加因果边
        </button>
      </header>

      {causalityDraft.length === 0 ? (
        <p className="field-hint">可选。说明一个事件如何影响另一个事件。</p>
      ) : (
        causalityDraft.map((edge, edgeIndex) => {
          const edgeErrors = errors[edge.key];
          const edgeBaseId = `${baseId}-causal-${edge.key}`;
          const sourceId = `${edgeBaseId}-source`;
          const targetId = `${edgeBaseId}-target`;
          const explanationId = `${edgeBaseId}-explanation`;
          const sourceErrorId = `${edgeBaseId}-source-error`;
          const targetErrorId = `${edgeBaseId}-target-error`;
          const explanationErrorId = `${edgeBaseId}-explanation-error`;
          const targetIndex = draft.findIndex(
            (eventDraft) => eventDraft.key === edge.targetKey,
          );
          const batchSources =
            targetIndex === -1 ? draft : draft.slice(0, targetIndex);

          return (
            <fieldset className="causal-row" key={edge.key}>
              <legend>因果边 {edgeIndex + 1}</legend>
              <button
                className="text-button causal-row__remove"
                type="button"
                onClick={() => onRemove(edge.key)}
                aria-label={`删除第 ${edgeIndex + 1} 条因果边`}
                disabled={disabled}
              >
                删除
              </button>

              <div className="field">
                <label htmlFor={sourceId}>因果来源 {edgeIndex + 1}</label>
                <select
                  className="select"
                  id={sourceId}
                  value={edge.sourceRef}
                  onChange={(event) =>
                    onUpdate(edge.key, {
                      sourceRef: event.target.value,
                    })
                  }
                  aria-invalid={Boolean(edgeErrors?.source)}
                  aria-describedby={
                    edgeErrors?.source ? sourceErrorId : undefined
                  }
                  disabled={disabled}
                >
                  <option value="">选择已有事件或本批前序事件</option>
                  {visibleEvents.map((visibleEvent) => (
                    <option
                      value={`event:${visibleEvent.id}`}
                      key={`event:${visibleEvent.id}`}
                    >
                      已有 · {eventTitle(visibleEvent)}
                    </option>
                  ))}
                  {batchSources.map((batchEvent) => (
                    <option
                      value={`key:${batchEvent.key}`}
                      key={`key:${batchEvent.key}`}
                    >
                      本批 · {batchEvent.title.trim() || "未命名事件"}
                    </option>
                  ))}
                </select>
                {edgeErrors?.source && (
                  <p className="field-error" id={sourceErrorId}>
                    {edgeErrors.source}
                  </p>
                )}
              </div>

              <div className="field">
                <label htmlFor={targetId}>因果目标 {edgeIndex + 1}</label>
                <select
                  className="select"
                  id={targetId}
                  value={edge.targetKey}
                  onChange={(event) =>
                    onUpdate(edge.key, {
                      targetKey: event.target.value,
                    })
                  }
                  aria-invalid={Boolean(edgeErrors?.target)}
                  aria-describedby={
                    edgeErrors?.target ? targetErrorId : undefined
                  }
                  disabled={disabled}
                >
                  <option value="">选择本批事件</option>
                  {draft.map((batchEvent, batchIndex) => (
                    <option value={batchEvent.key} key={batchEvent.key}>
                      事件 {batchIndex + 1} ·{" "}
                      {batchEvent.title.trim() || "未命名事件"}
                    </option>
                  ))}
                </select>
                {edgeErrors?.target && (
                  <p className="field-error" id={targetErrorId}>
                    {edgeErrors.target}
                  </p>
                )}
              </div>

              <div className="field">
                <label htmlFor={explanationId}>因果说明 {edgeIndex + 1}</label>
                <textarea
                  className="textarea textarea--short"
                  id={explanationId}
                  value={edge.explanation}
                  onChange={(event) =>
                    onUpdate(edge.key, {
                      explanation: event.target.value,
                    })
                  }
                  aria-invalid={Boolean(edgeErrors?.explanation)}
                  aria-describedby={
                    edgeErrors?.explanation ? explanationErrorId : undefined
                  }
                  rows={3}
                  placeholder="说明影响路径，而不只是时间先后"
                  disabled={disabled}
                />
                {edgeErrors?.explanation && (
                  <p className="field-error" id={explanationErrorId}>
                    {edgeErrors.explanation}
                  </p>
                )}
              </div>
            </fieldset>
          );
        })
      )}
    </section>
  );
}
