import { useEffect, useId, useRef, useState } from "react";
import {
  MOTION_OPTIONS,
  SCHEME_OPTIONS,
  SURFACE_OPTIONS,
  useAppearance,
} from "./appearance";

export default function AppearanceMenu() {
  const { scheme, surface, motion, setScheme, setSurface, setMotion } =
    useAppearance();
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
        <div
          className="appearance-popover"
          id={panelId}
          role="region"
          aria-label="外观设置"
        >
          <div className="appearance-group">
            <span className="appearance-group__label">配色方案</span>
            <div className="appearance-swatches" role="radiogroup" aria-label="配色方案">
              {SCHEME_OPTIONS.map((option) => (
                <button
                  key={option.id}
                  type="button"
                  role="radio"
                  aria-checked={scheme === option.id}
                  className={`appearance-chip${
                    scheme === option.id ? " appearance-chip--active" : ""
                  }`}
                  onClick={() => setScheme(option.id)}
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
            <span className="appearance-group__label">画面氛围</span>
            <div className="appearance-segments" role="radiogroup" aria-label="画面氛围">
              {SURFACE_OPTIONS.map((option) => (
                <button
                  key={option.id}
                  type="button"
                  role="radio"
                  aria-checked={surface === option.id}
                  className={`appearance-seg${
                    surface === option.id ? " appearance-seg--active" : ""
                  }`}
                  onClick={() => setSurface(option.id)}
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
                <button
                  key={option.id}
                  type="button"
                  role="radio"
                  aria-checked={motion === option.id}
                  className={`appearance-seg${
                    motion === option.id ? " appearance-seg--active" : ""
                  }`}
                  onClick={() => setMotion(option.id)}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
