import { type FormEvent, useId, useRef, useState } from "react";
import { getRequestErrorMessage, type ChronicleEvent, type ForkInput } from "../lib/books";
import { AppLink, bookPath } from "../lib/routing";

interface ForkFieldErrors {
  name?: string;
  hypothesis?: string;
}

interface ForkFormProps {
  bookId: string;
  parentBranchId: string;
  event: ChronicleEvent;
  formId: string;
  onFork: (input: ForkInput) => Promise<void>;
  onCancel: () => void;
}

export default function ForkForm({
  bookId,
  parentBranchId,
  event,
  formId,
  onFork,
  onCancel,
}: ForkFormProps) {
  const baseId = useId();
  const submitRef = useRef(false);
  const [name, setName] = useState("");
  const [hypothesis, setHypothesis] = useState("");
  const [errors, setErrors] = useState<ForkFieldErrors>({});
  const [requestError, setRequestError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const nameId = `${baseId}-name`;
  const hypothesisId = `${baseId}-hypothesis`;
  const nameErrorId = `${baseId}-name-error`;
  const hypothesisErrorId = `${baseId}-hypothesis-error`;
  const title = event.title.trim() || "未命名事件";

  async function handleSubmit(
    submitEvent: FormEvent<HTMLFormElement>,
  ): Promise<void> {
    submitEvent.preventDefault();

    if (submitRef.current) {
      return;
    }

    const nextErrors: ForkFieldErrors = {};

    if (!name.trim()) {
      nextErrors.name = "请填写分支名称。";
    }

    if (!hypothesis.trim()) {
      nextErrors.hypothesis = "请填写改变的条件。";
    }

    setErrors(nextErrors);
    setRequestError(null);

    if (nextErrors.name || nextErrors.hypothesis) {
      return;
    }

    submitRef.current = true;
    setSubmitting(true);

    try {
      await onFork({
        eventId: event.id,
        name: name.trim(),
        hypothesis: hypothesis.trim(),
      });
    } catch (error) {
      setRequestError(getRequestErrorMessage(error));
    } finally {
      submitRef.current = false;
      setSubmitting(false);
    }
  }

  return (
    <section
      className="fork-form"
      id={formId}
      aria-labelledby={`${formId}-title`}
    >
      <header className="fork-form__header">
        <h4 id={`${formId}-title`}>从《{title}》分叉</h4>
        <p>
          分叉点{" "}
          <AppLink
            href={bookPath(bookId, parentBranchId, event.id)}
            aria-label={`打开分叉点《${title}》`}
          >
            《{title}》
          </AppLink>{" "}
          <code>{event.id}</code>
        </p>
      </header>

      <form
        className="fork-form__fields"
        onSubmit={handleSubmit}
        aria-labelledby={`${formId}-title`}
        aria-busy={submitting}
        noValidate
      >
        <div className="field">
          <label htmlFor={nameId}>分支名称</label>
          <input
            className="input"
            id={nameId}
            name="fork-name"
            value={name}
            onChange={(changeEvent) => {
              setName(changeEvent.target.value);
              setErrors((current) => ({
                ...current,
                name: undefined,
              }));
              setRequestError(null);
            }}
            aria-invalid={Boolean(errors.name)}
            aria-describedby={errors.name ? nameErrorId : undefined}
            autoComplete="off"
            // biome-ignore lint/a11y/noAutofocus: user explicitly opened the fork form dialog
            autoFocus
            disabled={submitting}
          />
          {errors.name && (
            <p className="field-error" id={nameErrorId}>
              {errors.name}
            </p>
          )}
        </div>

        <div className="field">
          <label htmlFor={hypothesisId}>分叉假设</label>
          <textarea
            className="textarea textarea--short"
            id={hypothesisId}
            name="fork-hypothesis"
            value={hypothesis}
            onChange={(changeEvent) => {
              setHypothesis(changeEvent.target.value);
              setErrors((current) => ({
                ...current,
                hypothesis: undefined,
              }));
              setRequestError(null);
            }}
            aria-invalid={Boolean(errors.hypothesis)}
            aria-describedby={
              errors.hypothesis ? hypothesisErrorId : undefined
            }
            placeholder="例如：如果这一版推迟扩展接口会怎样"
            rows={4}
            disabled={submitting}
          />
          {errors.hypothesis && (
            <p className="field-error" id={hypothesisErrorId}>
              {errors.hypothesis}
            </p>
          )}
        </div>

        {requestError && (
          <p className="status-message status-message--error" role="alert">
            {requestError}
          </p>
        )}

        <div className="fork-form__actions">
          <button
            className="button button--primary"
            type="submit"
            disabled={submitting}
          >
            {submitting ? "正在创建…" : "创建分支"}
          </button>
          <button
            className="button button--quiet"
            type="button"
            onClick={onCancel}
            disabled={submitting}
          >
            取消分叉
          </button>
        </div>
      </form>
    </section>
  );
}
