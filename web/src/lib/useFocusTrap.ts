import { type RefObject, useEffect, useRef } from "react";

const FOCUSABLE_SELECTOR =
  'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

const activeTrapStack: symbol[] = [];

function isElementVisible(element: HTMLElement): boolean {
  if (element.getClientRects().length === 0) {
    return false;
  }
  return window.getComputedStyle(element).visibility !== "hidden";
}

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(
    container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
  ).filter(isElementVisible);
}

interface UseFocusTrapOptions {
  active: boolean;
  containerRef: RefObject<HTMLElement | null>;
  initialFocusRef?: RefObject<HTMLElement | null>;
  canClose?: boolean;
  onEscape?: () => void;
}

export function useFocusTrap({
  active,
  containerRef,
  initialFocusRef,
  canClose = true,
  onEscape,
}: UseFocusTrapOptions): void {
  const onEscapeRef = useRef(onEscape);
  onEscapeRef.current = onEscape;
  const canCloseRef = useRef(canClose);
  canCloseRef.current = canClose;

  useEffect(() => {
    if (!active) {
      return;
    }

    const token = Symbol("focus-trap");
    activeTrapStack.push(token);

    const previousFocus =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;

    const focusInitial = () => {
      if (initialFocusRef?.current) {
        initialFocusRef.current.focus({ preventScroll: true });
        return;
      }
      const container = containerRef.current;
      if (!container) {
        return;
      }
      const [first] = getFocusableElements(container);
      first?.focus({ preventScroll: true });
    };

    focusInitial();

    function handleKeyDown(event: KeyboardEvent): void {
      if (activeTrapStack.at(-1) !== token) {
        return;
      }

      if (event.key === "Escape") {
        if (
          event.target instanceof Node &&
          document.querySelector(".appearance-menu")?.contains(event.target)
        ) {
          return;
        }
        if (canCloseRef.current && onEscapeRef.current) {
          event.preventDefault();
          onEscapeRef.current();
        }
        return;
      }

      if (event.key !== "Tab") {
        return;
      }
      const container = containerRef.current;
      if (!container) {
        return;
      }
      const focusable = getFocusableElements(container);
      const first = focusable[0];
      const last = focusable.at(-1);
      if (!first || !last) {
        event.preventDefault();
        return;
      }

      const current = document.activeElement;
      if (!(current instanceof Node) || !container.contains(current)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
        return;
      }

      if (event.shiftKey && current === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && current === last) {
        event.preventDefault();
        first.focus();
      }
    }

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      const index = activeTrapStack.lastIndexOf(token);
      if (index !== -1) {
        activeTrapStack.splice(index, 1);
      }
      if (previousFocus?.isConnected) {
        previousFocus.focus();
      }
    };
  }, [active, containerRef, initialFocusRef]);
}
