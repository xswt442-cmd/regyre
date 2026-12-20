export interface SourceDraft {
  key: string;
  label: string;
  url: string;
}

export interface SourceFieldErrors {
  label?: string;
  url?: string;
}

interface SourceListEditorProps {
  baseId: string;
  sources: SourceDraft[];
  errors: Record<string, SourceFieldErrors>;
  disabled: boolean;
  onAdd: () => void;
  onUpdate: (
    sourceKey: string,
    patch: Partial<Pick<SourceDraft, "label" | "url">>,
  ) => void;
  onRemove: (sourceKey: string) => void;
  legend: string;
  hint?: string;
  labelPrefix?: string;
  namePrefix?: string;
  fieldsetClassName?: string;
  rowClassName?: string;
  rowHeaderClassName?: string;
  numberClassName?: string;
  removeLabel?: (index: number) => string;
  removeButtonText?: string;
  addAriaLabel?: string;
  labelPlaceholder?: string;
}

export default function SourceListEditor({
  baseId,
  sources,
  errors,
  disabled,
  onAdd,
  onUpdate,
  onRemove,
  legend,
  hint,
  labelPrefix = "",
  namePrefix,
  fieldsetClassName = "source-editor",
  rowClassName = "source-row",
  rowHeaderClassName = "source-row__header",
  numberClassName,
  removeLabel,
  removeButtonText = "删除",
  addAriaLabel,
  labelPlaceholder,
}: SourceListEditorProps) {
  return (
    <fieldset className={fieldsetClassName}>
      <legend>{legend}</legend>
      {hint && <p className="field-hint">{hint}</p>}

      {sources.map((source, sourceIndex) => {
        const sourceErrors = errors[source.key];
        const labelId = `${baseId}-source-label-${source.key}`;
        const urlId = `${baseId}-source-url-${source.key}`;
        const labelErrorId = `${baseId}-source-label-error-${source.key}`;
        const urlErrorId = `${baseId}-source-url-error-${source.key}`;

        return (
          <div className={rowClassName} key={source.key}>
            <div className={rowHeaderClassName}>
              <span className={numberClassName}>来源 {sourceIndex + 1}</span>
              <button
                className="text-button"
                type="button"
                onClick={() => onRemove(source.key)}
                aria-label={removeLabel ? removeLabel(sourceIndex) : undefined}
                disabled={disabled}
              >
                {removeButtonText}
              </button>
            </div>

            <div className="field">
              <label htmlFor={labelId}>{labelPrefix}来源说明</label>
              <input
                className="input"
                id={labelId}
                name={
                  namePrefix
                    ? `${namePrefix}-source-label-${sourceIndex}`
                    : undefined
                }
                value={source.label}
                onChange={(event) =>
                  onUpdate(source.key, {
                    label: event.target.value,
                  })
                }
                aria-invalid={Boolean(sourceErrors?.label)}
                aria-describedby={
                  sourceErrors?.label ? labelErrorId : undefined
                }
                placeholder={labelPlaceholder}
                autoComplete="off"
                disabled={disabled}
              />
              {sourceErrors?.label && (
                <p className="field-error" id={labelErrorId}>
                  {sourceErrors.label}
                </p>
              )}
            </div>

            <div className="field">
              <label htmlFor={urlId}>{labelPrefix}来源链接</label>
              <input
                className="input"
                id={urlId}
                name={
                  namePrefix
                    ? `${namePrefix}-source-url-${sourceIndex}`
                    : undefined
                }
                type="url"
                value={source.url}
                onChange={(event) =>
                  onUpdate(source.key, {
                    url: event.target.value,
                  })
                }
                aria-invalid={Boolean(sourceErrors?.url)}
                aria-describedby={sourceErrors?.url ? urlErrorId : undefined}
                placeholder="https://"
                inputMode="url"
                autoComplete="url"
                disabled={disabled}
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
        onClick={onAdd}
        disabled={disabled}
        aria-label={addAriaLabel}
      >
        添加来源
      </button>
    </fieldset>
  );
}
