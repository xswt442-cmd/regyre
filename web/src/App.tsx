import { useEffect, useRef } from "react";
import logoUrl from "../../logo/transparent-bg/regyre-logo-128.png";
import ReaderPage from "./ReaderPage";
import ShelfPage from "./ShelfPage";
import {
  AppLink,
  useDocumentTitle,
  useLocation,
} from "./routing";

function NotFoundPage() {
  const headingRef = useRef<HTMLHeadingElement>(null);

  useDocumentTitle("页面不存在 · regyre");

  useEffect(() => {
    headingRef.current?.focus();
  }, []);

  return (
    <main className="page" id="main-content">
      <section className="state-panel state-panel--empty">
        <h1 ref={headingRef} tabIndex={-1}>
          页面不存在
        </h1>
        <p>这个地址没有对应的书架、史书或分支。</p>
        <AppLink className="button button--primary" href="/">
          返回书架
        </AppLink>
      </section>
    </main>
  );
}

function decodePathSegment(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch (error) {
    if (error instanceof URIError) {
      return null;
    }

    throw error;
  }
}

export default function App() {
  const location = useLocation();
  const queryIndex = location.indexOf("?");
  const pathname =
    queryIndex === -1 ? location : location.slice(0, queryIndex);
  const query =
    queryIndex === -1 ? "" : location.slice(queryIndex + 1);
  const searchParams = new URLSearchParams(query);
  const readerMatch = /^\/books\/([^/]+)\/?$/.exec(pathname);
  const readerBookId = readerMatch?.[1]
    ? decodePathSegment(readerMatch[1])
    : null;
  const isShelf = pathname === "/" || pathname === "";
  const isReader = Boolean(readerMatch && readerBookId);

  let content;

  if (isShelf) {
    content = <ShelfPage />;
  } else if (isReader && readerBookId) {
    content = (
      <ReaderPage
        key={readerBookId}
        bookId={readerBookId}
        branchParam={searchParams.get("branch")}
        eventParam={searchParams.get("event")}
      />
    );
  } else {
    content = <NotFoundPage />;
  }

  return (
    <div className="app-shell">
      <a className="skip-link" href="#main-content">
        跳到主要内容
      </a>
      <header className="site-header">
        <div className="site-header__inner">
          <AppLink className="brand" href="/" aria-label="regyre 书架">
            <img
              className="brand-logo"
              src={logoUrl}
              alt=""
              width="44"
              height="44"
            />
            <span className="brand-copy">
              <span className="brand-name">regyre</span>
              <span className="brand-subtitle">史书工作台</span>
            </span>
          </AppLink>
          {isReader && (
            <nav className="header-nav" aria-label="史书导航">
              <AppLink className="header-link" href="/">
                返回书架
              </AppLink>
            </nav>
          )}
        </div>
      </header>
      {content}
    </div>
  );
}
