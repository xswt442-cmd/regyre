import {
  type KeyboardEvent as ReactKeyboardEvent,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import {
  FONT_OPTIONS,
  MOTION_OPTIONS,
  SCHEME_OPTIONS,
  SURFACE_OPTIONS,
  useAppearance,
} from "./appearance";

function handleRadioKeyDown<T extends string>(
  event: ReactKeyboardEvent<HTMLButtonElement>,
  options: ReadonlyArray<{ id: T }>,
  current: T,
  onChange: (id: T) => void,
): void {
  const direction =
    event.key === "ArrowRight" || event.key === "ArrowDown"
      ? 1
      : event.key === "ArrowLeft" || event.key === "ArrowUp"
        ? -1
        : 0;
  const targetIndex =
    event.key === "Home"
      ? 0
      : event.key === "End"
        ? options.length - 1
        : direction === 0
          ? -1
          : (options.findIndex((option) => option.id === current) +
              direction +
              options.length) %
            options.length;

  if (targetIndex === -1) {
    return;
  }

  const target = options[targetIndex];
  if (!target) {
    return;
  }

  event.preventDefault();
  onChange(target.id);
  const radios =
    event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>(
      '[role="radio"]',
    );
  radios?.[targetIndex]?.focus();
}

export default function AppearanceMenu() {
  const {
    scheme,
    font,
    surface,
    motion,
    setScheme,
    setFont,
    setSurface,
    setMotion,
  } = useAppearance();
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();

  useEffect(() => {
    if (!open) {
      return;
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setOpen(false);
        triggerRef.current?.focus();
      }
    }

    function handlePointerDown(event: PointerEvent) {
      if (
        containerRef.current &&
        event.target instanceof Node &&
        !containerRef.current.contains(event.target)
      ) {
        setOpen(false);
      }
    }

    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("pointerdown", handlePointerDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("pointerdown", handlePointerDown);
    };
  }, [open]);

  return (
    <div className="appearance-menu" ref={containerRef}>
      <button
        ref={triggerRef}
        className="header-link header-session-button"
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((current) => !current)}
      >
        外观
      </button>
      {open && (
        <section
          className="appearance-popover"
          id={panelId}
          aria-label="外观设置"
        >
          <div className="appearance-group">
            <span className="appearance-group__label">配色方案</span>
            <div className="appearance-swatches" role="radiogroup" aria-label="配色方案">
              {SCHEME_OPTIONS.map((option) => (
                // biome-ignore lint/a11y/useSemanticElements: custom roving-tabindex radio button matches visual chip design
                <button
                  key={option.id}
                  type="button"
                  role="radio"
                  aria-checked={scheme === option.id}
                  tabIndex={scheme === option.id ? 0 : -1}
                  className={`appearance-chip${
                    scheme === option.id ? " appearance-chip--active" : ""
                  }`}
                  onClick={() => setScheme(option.id)}
                  onKeyDown={(event) =>
                    handleRadioKeyDown(
                      event,
                      SCHEME_OPTIONS,
                      scheme,
                      setScheme,
                    )
                  }
                >
                  <span
                    className="appearance-swatch"
                    style={{
                      background: option.swatchBg,
                      borderColor: option.swatchAccent,
                    }}
                    aria-hidden="true"
                  >
                    <span
                      className="appearance-swatch__dot"
                      style={{ background: option.swatchAccent }}
                    />
                  </span>
                  <span>{option.label}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="appearance-group">
            <span className="appearance-group__label">字体风格</span>
            <div className="appearance-segments" role="radiogroup" aria-label="字体风格">
              {FONT_OPTIONS.map((option) => (
                // biome-ignore lint/a11y/useSemanticElements: custom roving-tabindex radio button matches segmented control design
                <button
                  key={option.id}
                  type="button"
                  role="radio"
                  aria-checked={font === option.id}
                  tabIndex={font === option.id ? 0 : -1}
                  className={`appearance-seg${
                    font === option.id ? " appearance-seg--active" : ""
                  }`}
                  onClick={() => setFont(option.id)}
                  onKeyDown={(event) =>
                    handleRadioKeyDown(
                      event,
                      FONT_OPTIONS,
                      font,
                      setFont,
                    )
                  }
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>

          <div className="appearance-group">
            <span className="appearance-group__label">画面氛围</span>
            <div className="appearance-segments" role="radiogroup" aria-label="画面氛围">
              {SURFACE_OPTIONS.map((option) => (
                // biome-ignore lint/a11y/useSemanticElements: custom roving-tabindex radio button matches segmented control design
                <button
                  key={option.id}
                  type="button"
                  role="radio"
                  aria-checked={surface === option.id}
                  tabIndex={surface === option.id ? 0 : -1}
                  className={`appearance-seg${
                    surface === option.id ? " appearance-seg--active" : ""
                  }`}
                  onClick={() => setSurface(option.id)}
                  onKeyDown={(event) =>
                    handleRadioKeyDown(
                      event,
                      SURFACE_OPTIONS,
                      surface,
                      setSurface,
                    )
                  }
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>

          <div className="appearance-group">
            <span className="appearance-group__label">动效反馈</span>
            <div className="appearance-segments" role="radiogroup" aria-label="动效反馈">
              {MOTION_OPTIONS.map((option) => (
                // biome-ignore lint/a11y/useSemanticElements: custom roving-tabindex radio button matches segmented control design
                <button
                  key={option.id}
                  type="button"
                  role="radio"
                  aria-checked={motion === option.id}
                  tabIndex={motion === option.id ? 0 : -1}
                  className={`appearance-seg${
                    motion === option.id ? " appearance-seg--active" : ""
                  }`}
                  onClick={() => setMotion(option.id)}
                  onKeyDown={(event) =>
                    handleRadioKeyDown(
                      event,
                      MOTION_OPTIONS,
                      motion,
                      setMotion,
                    )
                  }
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
