import { act, useRef } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useFocusTrap } from "./useFocusTrap";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

function mockVisible(element: HTMLElement, visible = true): void {
  Object.defineProperty(element, "getClientRects", {
    configurable: true,
    value: () => (visible ? [{ width: 100, height: 24 }] : []),
  });
}

function ModalHarness({
  open,
  onEscape,
  hideSecond = false,
  id,
}: {
  open: boolean;
  onEscape: () => void;
  hideSecond?: boolean;
  id: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const firstRef = useRef<HTMLButtonElement>(null);
  useFocusTrap({
    active: open,
    containerRef: ref,
    initialFocusRef: firstRef,
    onEscape,
  });
  return (
    <div ref={ref} data-testid={id}>
      <button ref={firstRef} type="button" data-btn={`${id}-first`}>
        First
      </button>
      <button
        type="button"
        data-btn={`${id}-second`}
        style={hideSecond ? { visibility: "hidden" } : undefined}
      >
        Second
      </button>
      <button type="button" data-btn={`${id}-last`}>
        Last
      </button>
    </div>
  );
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("useFocusTrap", () => {
  it("delegates Escape to the topmost active trap only and restores focus on close", () => {
    const container = document.createElement("div");
    const trigger = document.createElement("button");
    document.body.append(trigger, container);
    trigger.focus();

    const root = createRoot(container);
    const outerEscape = vi.fn();
    const innerEscape = vi.fn();

    act(() => {
      root.render(
        <>
          <ModalHarness id="outer" open onEscape={outerEscape} />
          <ModalHarness id="inner" open={false} onEscape={innerEscape} />
        </>,
      );
    });

    const outerFirst = container.querySelector('[data-btn="outer-first"]');
    expect(document.activeElement).toBe(outerFirst);

    act(() => {
      root.render(
        <>
          <ModalHarness id="outer" open onEscape={outerEscape} />
          <ModalHarness id="inner" open onEscape={innerEscape} />
        </>,
      );
    });

    act(() => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    });
    expect(innerEscape).toHaveBeenCalledTimes(1);
    expect(outerEscape).toHaveBeenCalledTimes(0);

    act(() => {
      root.render(
        <>
          <ModalHarness id="outer" open onEscape={outerEscape} />
          <ModalHarness id="inner" open={false} onEscape={innerEscape} />
        </>,
      );
    });
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    });
    expect(outerEscape).toHaveBeenCalledTimes(1);

    act(() => {
      root.render(
        <>
          <ModalHarness id="outer" open={false} onEscape={outerEscape} />
          <ModalHarness id="inner" open={false} onEscape={innerEscape} />
        </>,
      );
    });
    expect(document.activeElement).toBe(trigger);

    act(() => {
      root.unmount();
    });
  });

  it("skips hidden elements when cycling Tab inside a trap", () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);

    act(() => {
      root.render(<ModalHarness id="single" open onEscape={vi.fn()} hideSecond />);
    });

    const first = container.querySelector(
      '[data-btn="single-first"]',
    ) as HTMLElement;
    const second = container.querySelector(
      '[data-btn="single-second"]',
    ) as HTMLElement;
    const last = container.querySelector(
      '[data-btn="single-last"]',
    ) as HTMLElement;

    mockVisible(first, true);
    mockVisible(second, false);
    mockVisible(last, true);

    last.focus();
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Tab",
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(document.activeElement).toBe(first);

    act(() => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Tab",
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(document.activeElement).toBe(last);

    act(() => {
      root.unmount();
    });
  });
});
