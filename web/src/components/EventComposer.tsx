import {
  type FormEvent,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import {
  ApiError,
  getRequestErrorMessage,
  type AppendEventsInput,
  type AppendEventsResult,
  type BatchEventInput,
  type Branch,
  type CausalEdgeInput,
  type ChronicleEvent,
  type EventInput,
  type Source,
} from "../lib/books";
import { generateUuid } from "../lib/uuid";

interface SourceDraft {
  key: string;
  label: string;
  url: string;
}

interface EventDraft {
  key: string;
  title: string;
  body: string;
  displayTime: string;
  sources: SourceDraft[];
}

interface CausalDraft {
  key: string;
  sourceRef: string;
  targetKey: string;
  explanation: string;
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

interface CausalFieldErrors {
  source?: string;
  target?: string;
  explanation?: string;
}

interface ComposerErrors {
  events: Record<string, EventFieldErrors>;
  causality: Record<string, CausalFieldErrors>;
}

interface EventFailure {
  message: string;
  canReloadHead: boolean;
  currentHeadId: string | null;
  currentRevision: number | null;
}

interface EventComposerProps {
  branch: Branch;
  visibleEvents: ChronicleEvent[];
  expectedRevision: number;
  expectedHeadId: string | null;
  onAppend: (input: AppendEventsInput) => Promise<AppendEventsResult>;
  onReloadHead: () => Promise<void>;
}

const emptyErrors: ComposerErrors = {
  events: {},
  causality: {},
};

function createOperationId(): string {
  return generateUuid();
}

function createSourceDraft(): SourceDraft {
  return {
    key: generateUuid(),
    label: "",
    url: "",
  };
}

function createEventDraft(): EventDraft {
  return {
    key: generateUuid(),
    title: "",
    body: "",
    displayTime: "",
    sources: [],
  };
}

function createCausalDraft(): CausalDraft {
  return {
    key: generateUuid(),
    sourceRef: "",
    targetKey: "",
    explanation: "",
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

function validateCausalDraft(
  draft: CausalDraft,
  events: EventDraft[],
): CausalFieldErrors {
  const errors: CausalFieldErrors = {};
  const targetIndex = events.findIndex((event) => event.key === draft.targetKey);

  if (!draft.sourceRef) {
    errors.source = "请选择因果来源。";
  } else if (draft.sourceRef.startsWith("key:")) {
    const sourceKey = draft.sourceRef.slice(4);
    const sourceIndex = events.findIndex((event) => event.key === sourceKey);

    if (targetIndex !== -1 && sourceIndex >= targetIndex) {
      errors.source = "因果来源必须早于目标事件。";
    }
  }

  if (!draft.targetKey) {
    errors.target = "请选择因果目标。";
  }

  if (!draft.explanation.trim()) {
    errors.explanation = "请说明因果影响。";
  }

  return errors;
}

function hasErrors(errors: ComposerErrors): boolean {
  return (
    Object.values(errors.events).some(
      (eventErrors) =>
        Boolean(eventErrors.title || eventErrors.body) ||
        Object.keys(eventErrors.sources).length > 0,
    ) ||
    Object.values(errors.causality).some(
      (edgeErrors) =>
        Boolean(
          edgeErrors.source ||
            edgeErrors.target ||
            edgeErrors.explanation,
        ),
    )
  );
}

function branchLabel(branch: Branch): string {
  const name = branch.name.trim() || "未命名分支";
  return branch.baseline ? `${name}（基线）` : `${name}（推演）`;
}

function eventTitle(event: ChronicleEvent): string {
  return event.title.trim() || "未命名事件";
}

export default function EventComposer({
  branch,
  visibleEvents,
  expectedRevision,
  expectedHeadId,
  onAppend,
  onReloadHead,
}: EventComposerProps) {
  const baseId = useId();
  const submitRef = useRef(false);
  const reloadRevisionSyncRef = useRef(false);
  const operationRef = useRef<{
    id: string;
    payloadKey: string | null;
  }>({
    id: createOperationId(),
    payloadKey: null,
  });
  const [snapshot, setSnapshot] = useState(() => ({
    revision: expectedRevision,
    headId: expectedHeadId,
  }));
  const [draft, setDraft] = useState<EventDraft[]>(() => [
    createEventDraft(),
  ]);
  const [causalityDraft, setCausalityDraft] = useState<CausalDraft[]>([]);
  const [errors, setErrors] = useState<ComposerErrors>(emptyErrors);
  const [failure, setFailure] = useState<EventFailure | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [reloading, setReloading] = useState(false);

  const isDraftPristine =
    draft.length === 1 &&
    draft[0]?.title === "" &&
    draft[0]?.body === "" &&
    draft[0]?.displayTime === "" &&
    draft[0]?.sources.length === 0 &&
    causalityDraft.length === 0;
  const externallyChanged =
    expectedRevision !== snapshot.revision || expectedHeadId !== snapshot.headId;
  const staleDraft = !isDraftPristine && externallyChanged;

  useEffect(() => {
    if (!externallyChanged) {
      reloadRevisionSyncRef.current = false;
      return;
    }
    if (
      (isDraftPristine && !failure) ||
      (reloadRevisionSyncRef.current && expectedHeadId === snapshot.headId)
    ) {
      reloadRevisionSyncRef.current = false;
      setSnapshot({
        revision: expectedRevision,
        headId: expectedHeadId,
      });
    } else if (reloadRevisionSyncRef.current) {
      reloadRevisionSyncRef.current = false;
    }
  }, [
    isDraftPristine,
    failure,
    externallyChanged,
    expectedRevision,
    expectedHeadId,
    snapshot.headId,
  ]);

  const composerTitleId = `${baseId}-composer-title`;

  function clearFeedback(): void {
    setFailure(null);
    setStatus(null);
  }

  function clearEventFieldError(
    eventKey: string,
    field: "title" | "body",
  ): void {
    setErrors((current) => {
      const eventErrors = current.events[eventKey];

      if (!eventErrors) {
        return current;
      }

      return {
        ...current,
        events: {
          ...current.events,
          [eventKey]: {
            ...eventErrors,
            [field]: undefined,
          },
        },
      };
    });
  }

  function clearSourceError(
    eventKey: string,
    sourceKey: string,
  ): void {
    setErrors((current) => {
      const eventErrors = current.events[eventKey];

      if (!eventErrors) {
        return current;
      }

      const nextSources = { ...eventErrors.sources };
      delete nextSources[sourceKey];

      return {
        ...current,
        events: {
          ...current.events,
          [eventKey]: {
            ...eventErrors,
            sources: nextSources,
          },
        },
      };
    });
  }

  function updateEvent(
    eventKey: string,
    patch: Partial<Pick<EventDraft, "title" | "body" | "displayTime">>,
  ): void {
    setDraft((current) =>
      current.map((event) =>
        event.key === eventKey ? { ...event, ...patch } : event,
      ),
    );

    if (patch.title !== undefined) {
      clearEventFieldError(eventKey, "title");
    }

    if (patch.body !== undefined) {
      clearEventFieldError(eventKey, "body");
    }

    clearFeedback();
  }

  function addEvent(): void {
    setDraft((current) => [...current, createEventDraft()]);
    clearFeedback();
  }

  function removeEvent(eventKey: string): void {
    setDraft((current) =>
      current.filter((event) => event.key !== eventKey),
    );
    setCausalityDraft((current) =>
      current.filter(
        (edge) =>
          edge.targetKey !== eventKey &&
          edge.sourceRef !== `key:${eventKey}`,
      ),
    );
    setErrors((current) => {
      const nextEvents = { ...current.events };
      delete nextEvents[eventKey];
      return {
        events: nextEvents,
        causality: {},
      };
    });
    clearFeedback();
  }

  function updateSource(
    eventKey: string,
    sourceKey: string,
    patch: Partial<Pick<SourceDraft, "label" | "url">>,
  ): void {
    setDraft((current) =>
      current.map((event) =>
        event.key === eventKey
          ? {
              ...event,
              sources: event.sources.map((source) =>
                source.key === sourceKey
                  ? { ...source, ...patch }
                  : source,
              ),
            }
          : event,
      ),
    );
    clearSourceError(eventKey, sourceKey);
    clearFeedback();
  }

  function addSource(eventKey: string): void {
    setDraft((current) =>
      current.map((event) =>
        event.key === eventKey
          ? {
              ...event,
              sources: [...event.sources, createSourceDraft()],
            }
          : event,
      ),
    );
    clearFeedback();
  }

  function removeSource(eventKey: string, sourceKey: string): void {
    setDraft((current) =>
      current.map((event) =>
        event.key === eventKey
          ? {
              ...event,
              sources: event.sources.filter(
                (source) => source.key !== sourceKey,
              ),
            }
          : event,
      ),
    );
    clearSourceError(eventKey, sourceKey);
    clearFeedback();
  }

  function addCausalEdge(): void {
    setCausalityDraft((current) => [...current, createCausalDraft()]);
    clearFeedback();
  }

  function updateCausalEdge(
    edgeKey: string,
    patch: Partial<
      Pick<CausalDraft, "sourceRef" | "targetKey" | "explanation">
    >,
  ): void {
    let clearedSource = false;
    setCausalityDraft((current) =>
      current.map((edge) => {
        if (edge.key !== edgeKey) {
          return edge;
        }
        const nextEdge = { ...edge, ...patch };
        if (patch.targetKey !== undefined && nextEdge.sourceRef.startsWith("key:")) {
          const sourceKey = nextEdge.sourceRef.slice(4);
          const nextTargetIndex = draft.findIndex((item) => item.key === patch.targetKey);
          const sourceIndex = draft.findIndex((item) => item.key === sourceKey);
          if (nextTargetIndex !== -1 && (sourceIndex === -1 || sourceIndex >= nextTargetIndex)) {
            nextEdge.sourceRef = "";
            clearedSource = true;
          }
        }
        return nextEdge;
      }),
    );
    setErrors((current) => {
      const edgeErrors = current.causality[edgeKey];

      if (!edgeErrors) {
        return current;
      }

      return {
        ...current,
        causality: {
          ...current.causality,
          [edgeKey]: {
            ...edgeErrors,
            source:
              patch.sourceRef !== undefined || clearedSource
                ? undefined
                : edgeErrors.source,
            target:
              patch.targetKey !== undefined
                ? undefined
                : edgeErrors.target,
            explanation:
              patch.explanation !== undefined
                ? undefined
                : edgeErrors.explanation,
          },
        },
      };
    });
    clearFeedback();
  }

  function removeCausalEdge(edgeKey: string): void {
    setCausalityDraft((current) =>
      current.filter((edge) => edge.key !== edgeKey),
    );
    setErrors((current) => {
      const nextCausality = { ...current.causality };
      delete nextCausality[edgeKey];
      return { ...current, causality: nextCausality };
    });
    clearFeedback();
  }

  async function reloadHead(): Promise<void> {
    if (reloading) {
      return;
    }

    setReloading(true);
    reloadRevisionSyncRef.current = true;

    try {
      await onReloadHead();
      setFailure(null);
      setStatus(
        isDraftPristine
          ? "已读取最新末尾。"
          : "已读取最新末尾。草稿仍在，若分支末尾未变可直接保存。",
      );
    } catch (error) {
      reloadRevisionSyncRef.current = false;
      setFailure({
        message: getRequestErrorMessage(error),
        canReloadHead: false,
        currentHeadId: null,
        currentRevision: null,
      });
    } finally {
      setReloading(false);
    }
  }

  function confirmSnapshotOnLatestHead(): void {
    setSnapshot({
      revision: expectedRevision,
      headId: expectedHeadId,
    });
    setFailure(null);
    setStatus("已确认基于当前最新分支末尾，可以保存续写。");
  }

  function discardDraft(): void {
    setDraft([createEventDraft()]);
    setCausalityDraft([]);
    setErrors(emptyErrors);
    setFailure(null);
    setSnapshot({
      revision: expectedRevision,
      headId: expectedHeadId,
    });
    operationRef.current = {
      id: createOperationId(),
      payloadKey: null,
    };
    setStatus("已清空草稿并同步到最新分支末尾。");
  }

  async function handleSubmit(
    event: FormEvent<HTMLFormElement>,
  ): Promise<void> {
    event.preventDefault();

    if (submitRef.current || reloading || staleDraft) {
      return;
    }

    const nextEventErrors: Record<string, EventFieldErrors> = {};

    for (const eventDraft of draft) {
      const eventErrors = validateEventDraft(eventDraft);

      if (
        eventErrors.title ||
        eventErrors.body ||
        Object.keys(eventErrors.sources).length > 0
      ) {
        nextEventErrors[eventDraft.key] = eventErrors;
      }
    }

    const nextCausalErrors: Record<string, CausalFieldErrors> = {};

    for (const edge of causalityDraft) {
      const edgeErrors = validateCausalDraft(edge, draft);

      if (edgeErrors.source || edgeErrors.target || edgeErrors.explanation) {
        nextCausalErrors[edge.key] = edgeErrors;
      }
    }

    const nextErrors: ComposerErrors = {
      events: nextEventErrors,
      causality: nextCausalErrors,
    };

    setErrors(nextErrors);
    setFailure(null);
    setStatus(null);

    if (hasErrors(nextErrors)) {
      return;
    }

    const events: BatchEventInput[] = draft.map((eventDraft) => ({
      key: eventDraft.key,
      ...normalizedEvent(eventDraft),
    }));
    const causality: CausalEdgeInput[] = causalityDraft.map((edge) => ({
      source: edge.sourceRef.startsWith("key:")
        ? { key: edge.sourceRef.slice(4) }
        : { eventId: edge.sourceRef.slice(6) },
      targetKey: edge.targetKey,
      explanation: edge.explanation.trim(),
    }));
    const payloadKey = JSON.stringify({
      expectedRevision: snapshot.revision,
      expectedHeadId: snapshot.headId,
      events,
      causality,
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
      const result = await onAppend({
        expectedRevision: snapshot.revision,
        operationId: operationRef.current.id,
        expectedHeadId: snapshot.headId,
        events,
        causality,
      });
      setSnapshot({
        revision: expectedRevision,
        headId: result.headEventId ?? snapshot.headId,
      });
      setDraft([createEventDraft()]);
      setCausalityDraft([]);
      setErrors(emptyErrors);
      setStatus(
        result.events.length === 1
          ? "事件已保存到当前分支末尾。"
          : `已保存 ${result.events.length} 个事件到当前分支末尾。`,
      );
      operationRef.current = {
        id: createOperationId(),
        payloadKey: null,
      };
    } catch (error) {
      const isHeadConflict =
        error instanceof ApiError &&
        error.code === "conflict";

      setFailure({
        message: getRequestErrorMessage(error),
        canReloadHead: isHeadConflict,
        currentHeadId:
          error instanceof ApiError ? error.currentHeadId : null,
        currentRevision:
          error instanceof ApiError ? error.currentRevision : null,
      });
    } finally {
      submitRef.current = false;
      setSubmitting(false);
    }
  }

  return (
    <section className="composer" aria-labelledby={composerTitleId}>
      <header className="composer__header">
        <h2 id={composerTitleId}>继续写</h2>
        <p>
          保存到 <strong>{branchLabel(branch)}</strong> 的{" "}
          {staleDraft ? `快照版本 ${snapshot.revision}（最新 ${expectedRevision}）` : `当前末尾，内容版本 ${snapshot.revision}`}。
        </p>
      </header>

      <form
        className="event-form"
        name="event-composer"
        onSubmit={handleSubmit}
        aria-labelledby={composerTitleId}
        aria-busy={submitting}
        noValidate
      >
        {draft.map((eventDraft, eventIndex) => {
          const eventErrors = errors.events[eventDraft.key];
          const fieldPrefix =
            eventIndex === 0 ? "事件" : `事件 ${eventIndex + 1}`;
          const displayTimeLabel =
            eventIndex === 0
              ? "日期或版本"
              : `事件 ${eventIndex + 1} 日期或版本`;
          const sourcePrefix =
            eventIndex === 0 ? "" : `事件 ${eventIndex + 1} `;
          const eventBaseId = `${baseId}-event-${eventDraft.key}`;
          const titleId = `${eventBaseId}-title`;
          const bodyId = `${eventBaseId}-body`;
          const displayTimeId = `${eventBaseId}-display-time`;
          const titleErrorId = `${eventBaseId}-title-error`;
          const bodyErrorId = `${eventBaseId}-body-error`;
          const eventHeadingId = `${eventBaseId}-heading`;

          return (
            <section
              className="batch-event"
              aria-labelledby={eventHeadingId}
              key={eventDraft.key}
            >
              <header className="batch-event__header">
                <h3 id={eventHeadingId}>事件 {eventIndex + 1}</h3>
                {eventIndex > 0 && (
                  <button
                    className="text-button"
                    type="button"
                    onClick={() => removeEvent(eventDraft.key)}
                    aria-label={`删除事件 ${eventIndex + 1}`}
                    disabled={submitting}
                  >
                    删除
                  </button>
                )}
              </header>

              <div className="field">
                <label htmlFor={titleId}>{fieldPrefix}标题</label>
                <input
                  className="input"
                  id={titleId}
                  name={`event-${eventIndex + 1}-title`}
                  value={eventDraft.title}
                  onChange={(event) =>
                    updateEvent(eventDraft.key, {
                      title: event.target.value,
                    })
                  }
                  aria-invalid={Boolean(eventErrors?.title)}
                  aria-describedby={
                    eventErrors?.title ? titleErrorId : undefined
                  }
                  autoComplete="off"
                  disabled={submitting}
                />
                {eventErrors?.title && (
                  <p className="field-error" id={titleErrorId}>
                    {eventErrors.title}
                  </p>
                )}
              </div>

              <div className="field">
                <label htmlFor={bodyId}>{fieldPrefix}正文</label>
                <textarea
                  className="textarea"
                  id={bodyId}
                  name={`event-${eventIndex + 1}-body`}
                  value={eventDraft.body}
                  onChange={(event) =>
                    updateEvent(eventDraft.key, {
                      body: event.target.value,
                    })
                  }
                  aria-invalid={Boolean(eventErrors?.body)}
                  aria-describedby={
                    eventErrors?.body ? bodyErrorId : undefined
                  }
                  rows={eventIndex === 0 ? 8 : 6}
                  disabled={submitting}
                />
                {eventErrors?.body && (
                  <p className="field-error" id={bodyErrorId}>
                    {eventErrors.body}
                  </p>
                )}
              </div>

              <div className="field">
                <label htmlFor={displayTimeId}>{displayTimeLabel}</label>
                <input
                  className="input"
                  id={displayTimeId}
                  name={`event-${eventIndex + 1}-display-time`}
                  value={eventDraft.displayTime}
                  onChange={(event) =>
                    updateEvent(eventDraft.key, {
                      displayTime: event.target.value,
                    })
                  }
                  placeholder="例如：约 1840 年、v2.1"
                  autoComplete="off"
                  disabled={submitting}
                />
                {eventIndex === 0 && (
                  <p className="field-hint">
                    可选。按资料原样填写，不必是精确日期。
                  </p>
                )}
              </div>

              <fieldset className="source-editor">
                <legend>
                  {eventIndex === 0
                    ? "资料来源"
                    : `事件 ${eventIndex + 1} 资料来源`}
                </legend>
                {eventIndex === 0 && (
                  <p className="field-hint">
                    可暂不附来源。阅读页会明确标出无来源记录。
                  </p>
                )}

                {eventDraft.sources.map((source, sourceIndex) => {
                  const sourceErrors = eventErrors?.sources[source.key];
                  const labelId = `${eventBaseId}-source-label-${source.key}`;
                  const urlId = `${eventBaseId}-source-url-${source.key}`;
                  const labelErrorId =
                    `${eventBaseId}-source-label-error-${source.key}`;
                  const urlErrorId =
                    `${eventBaseId}-source-url-error-${source.key}`;

                  return (
                    <div className="source-row" key={source.key}>
                      <div className="source-row__header">
                        <span className="source-row__number">
                          来源 {sourceIndex + 1}
                        </span>
                        <button
                          className="text-button"
                          type="button"
                          onClick={() =>
                            removeSource(eventDraft.key, source.key)
                          }
                          aria-label={
                            eventIndex === 0
                              ? `删除第 ${sourceIndex + 1} 条来源`
                              : `删除事件 ${eventIndex + 1} 的第 ${sourceIndex + 1} 条来源`
                          }
                          disabled={submitting}
                        >
                          删除
                        </button>
                      </div>

                      <div className="field">
                        <label htmlFor={labelId}>
                          {sourcePrefix}来源说明
                        </label>
                        <input
                          className="input"
                          id={labelId}
                          name={`event-${eventIndex + 1}-source-label-${sourceIndex}`}
                          value={source.label}
                          onChange={(event) =>
                            updateSource(eventDraft.key, source.key, {
                              label: event.target.value,
                            })
                          }
                          aria-invalid={Boolean(sourceErrors?.label)}
                          aria-describedby={
                            sourceErrors?.label
                              ? labelErrorId
                              : undefined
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
                        <label htmlFor={urlId}>
                          {sourcePrefix}来源链接
                        </label>
                        <input
                          className="input"
                          id={urlId}
                          name={`event-${eventIndex + 1}-source-url-${sourceIndex}`}
                          type="url"
                          value={source.url}
                          onChange={(event) =>
                            updateSource(eventDraft.key, source.key, {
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
                  onClick={() => addSource(eventDraft.key)}
                  disabled={submitting}
                  aria-label={
                    eventIndex === 0
                      ? "添加来源"
                      : `添加事件 ${eventIndex + 1} 来源`
                  }
                >
                  添加来源
                </button>
              </fieldset>
            </section>
          );
        })}

        <button
          className="button button--secondary"
          type="button"
          onClick={addEvent}
          disabled={submitting}
        >
          添加同批事件
        </button>

        <section className="causality-editor" aria-labelledby={`${baseId}-causality-title`}>
          <header className="causality-editor__header">
            <h3 id={`${baseId}-causality-title`}>因果关系</h3>
            <button
              className="text-button"
              type="button"
              onClick={addCausalEdge}
              disabled={submitting}
            >
              添加因果边
            </button>
          </header>

          {causalityDraft.length === 0 ? (
            <p className="field-hint">可选。说明一个事件如何影响另一个事件。</p>
          ) : (
            causalityDraft.map((edge, edgeIndex) => {
              const edgeErrors = errors.causality[edge.key];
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
                targetIndex === -1
                  ? draft
                  : draft.slice(0, targetIndex);

              return (
                <fieldset className="causal-row" key={edge.key}>
                  <legend>因果边 {edgeIndex + 1}</legend>
                  <button
                    className="text-button causal-row__remove"
                    type="button"
                    onClick={() => removeCausalEdge(edge.key)}
                    aria-label={`删除第 ${edgeIndex + 1} 条因果边`}
                    disabled={submitting}
                  >
                    删除
                  </button>

                  <div className="field">
                    <label htmlFor={sourceId}>
                      因果来源 {edgeIndex + 1}
                    </label>
                    <select
                      className="select"
                      id={sourceId}
                      value={edge.sourceRef}
                      onChange={(event) =>
                        updateCausalEdge(edge.key, {
                          sourceRef: event.target.value,
                        })
                      }
                      aria-invalid={Boolean(edgeErrors?.source)}
                      aria-describedby={
                        edgeErrors?.source ? sourceErrorId : undefined
                      }
                      disabled={submitting}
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
                    <label htmlFor={targetId}>
                      因果目标 {edgeIndex + 1}
                    </label>
                    <select
                      className="select"
                      id={targetId}
                      value={edge.targetKey}
                      onChange={(event) =>
                        updateCausalEdge(edge.key, {
                          targetKey: event.target.value,
                        })
                      }
                      aria-invalid={Boolean(edgeErrors?.target)}
                      aria-describedby={
                        edgeErrors?.target ? targetErrorId : undefined
                      }
                      disabled={submitting}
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
                    <label htmlFor={explanationId}>
                      因果说明 {edgeIndex + 1}
                    </label>
                    <textarea
                      className="textarea textarea--short"
                      id={explanationId}
                      value={edge.explanation}
                      onChange={(event) =>
                        updateCausalEdge(edge.key, {
                          explanation: event.target.value,
                        })
                      }
                      aria-invalid={Boolean(edgeErrors?.explanation)}
                      aria-describedby={
                        edgeErrors?.explanation
                          ? explanationErrorId
                          : undefined
                      }
                      rows={3}
                      placeholder="说明影响路径，而不只是时间先后"
                      disabled={submitting}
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

        {staleDraft && (
          <div className="status-message status-message--error" role="alert">
            <p>
              当前分支在编写续写草稿后已发生外部变更（草稿基于版本 {snapshot.revision} / 末尾{" "}
              <code>{snapshot.headId ?? "null"}</code>，当前最新为版本 {expectedRevision} / 末尾{" "}
              <code>{expectedHeadId ?? "null"}</code>）。请先核对新末尾再确认提交。
            </p>
            <div className="maintenance-actions">
              <button
                className="button button--secondary"
                type="button"
                onClick={confirmSnapshotOnLatestHead}
                disabled={submitting || reloading}
              >
                确认基于最新分支末尾续写
              </button>
              <button
                className="button button--quiet"
                type="button"
                onClick={discardDraft}
                disabled={submitting || reloading}
              >
                清空草稿
              </button>
            </div>
          </div>
        )}

        {failure && (
          <div className="status-message status-message--error" role="alert">
            <p>{failure.message}</p>
            {failure.currentHeadId && (
              <p className="status-message__detail">
                服务端当前末尾：<code>{failure.currentHeadId}</code>
              </p>
            )}
            {failure.currentRevision !== null && (
              <p className="status-message__detail">
                服务端当前版本：<code>{failure.currentRevision}</code>
              </p>
            )}
            {failure.canReloadHead && (
              <button
                className="button button--secondary"
                type="button"
                onClick={reloadHead}
                disabled={reloading || submitting}
              >
                {reloading ? "正在读取…" : "读取最新内容"}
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
          disabled={submitting || reloading || staleDraft}
        >
          {submitting
            ? "正在保存…"
            : draft.length > 1
              ? "保存批次"
              : "保存事件"}
        </button>
      </form>
    </section>
  );
}
