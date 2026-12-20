import {
  type AnchorHTMLAttributes,
  type MouseEvent,
  type ReactNode,
  useEffect,
  useSyncExternalStore,
} from "react";

const navigationEvent = "regyre:navigate";

function subscribeToLocation(onStoreChange: () => void): () => void {
  window.addEventListener("popstate", onStoreChange);
  window.addEventListener(navigationEvent, onStoreChange);

  return () => {
    window.removeEventListener("popstate", onStoreChange);
    window.removeEventListener(navigationEvent, onStoreChange);
  };
}

export function getLocationSnapshot(): string {
  return `${window.location.pathname}${window.location.search}`;
}

function getServerSnapshot(): string {
  return "/";
}

export function useLocation(): string {
  return useSyncExternalStore(
    subscribeToLocation,
    getLocationSnapshot,
    getServerSnapshot,
  );
}

export function navigate(
  href: string,
  options: { replace?: boolean; scroll?: boolean } = {},
): void {
  const current = getLocationSnapshot();

  if (current === href) {
    return;
  }

  if (options.replace) {
    window.history.replaceState(null, "", href);
  } else {
    window.history.pushState(null, "", href);
    if (options.scroll !== false) {
      window.scrollTo({ top: 0, left: 0 });
    }
  }

  window.dispatchEvent(new Event(navigationEvent));
}

interface AppLinkProps
  extends Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href"> {
  href: string;
  scroll?: boolean;
  children: ReactNode;
}

export function AppLink({
  href,
  scroll,
  children,
  onClick,
  ...anchorProps
}: AppLinkProps) {
  function handleClick(event: MouseEvent<HTMLAnchorElement>): void {
    onClick?.(event);

    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }

    event.preventDefault();
    navigate(href, { scroll });
  }

  return (
    <a {...anchorProps} href={href} onClick={handleClick}>
      {children}
    </a>
  );
}

export function bookPath(
  bookId: string,
  branchId?: string | null,
  eventId?: string | null,
): string {
  return bookViewPath(`/books/${encodeURIComponent(bookId)}`, branchId, eventId);
}

export function comparePath(bookId: string, anchor: string, left: string, right: string) {
  const params = new URLSearchParams({ anchor, left, right });
  return `/books/${encodeURIComponent(bookId)}/compare?${params}`;
}

export function graphPath(
  bookId: string,
  branchId?: string | null,
  eventId?: string | null,
): string {
  return bookViewPath(`/books/${encodeURIComponent(bookId)}/graph`, branchId, eventId);
}

function bookViewPath(
  path: string,
  branchId?: string | null,
  eventId?: string | null,
): string {
  const params = new URLSearchParams();

  if (branchId) {
    params.set("branch", branchId);
  }

  if (eventId) {
    params.set("event", eventId);
  }

  const query = params.toString();
  return query ? `${path}?${query}` : path;
}

export interface SavedLocation {
  branch: string;
  event: string | null;
}

function lastLocationKey(bookId: string): string {
  return `regyre:last-location:${bookId}`;
}

export function readLastLocation(bookId: string): SavedLocation | null {
  try {
    const value = window.localStorage.getItem(lastLocationKey(bookId));

    if (!value) {
      return null;
    }

    const parsed = JSON.parse(value) as unknown;

    if (
      typeof parsed === "object" &&
      parsed !== null &&
      "branch" in parsed &&
      typeof parsed.branch === "string" &&
      "event" in parsed &&
      (parsed.event === null || typeof parsed.event === "string")
    ) {
      return {
        branch: parsed.branch,
        event: parsed.event,
      };
    }
  } catch (error) {
    if (error instanceof DOMException || error instanceof SyntaxError) {
      return null;
    }

    throw error;
  }

  return null;
}

export function saveLastLocation(
  bookId: string,
  branchId: string,
  eventId: string | null,
): void {
  try {
    window.localStorage.setItem(
      lastLocationKey(bookId),
      JSON.stringify({ branch: branchId, event: eventId }),
    );
  } catch (error) {
    if (!(error instanceof DOMException)) {
      throw error;
    }
  }
}

export function clearLastLocation(bookId: string): void {
  try {
    window.localStorage.removeItem(lastLocationKey(bookId));
  } catch (error) {
    if (!(error instanceof DOMException)) {
      throw error;
    }
  }
}

export function clearAllLastLocations(): void {
  try {
    const keys: string[] = [];
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const key = window.localStorage.key(i);
      if (key?.startsWith("regyre:last-location:")) {
        keys.push(key);
      }
    }
    for (const key of keys) {
      window.localStorage.removeItem(key);
    }
  } catch (error) {
    if (!(error instanceof DOMException)) {
      throw error;
    }
  }
}

export function useDocumentTitle(title: string): void {
  useEffect(() => {
    document.title = title;
  }, [title]);
}
