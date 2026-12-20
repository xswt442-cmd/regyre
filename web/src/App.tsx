import { Component, type ErrorInfo, type ReactNode, useEffect, useRef } from "react";
import logoUrl from "../../logo/transparent-bg/regyre-logo-128.png";
import GraphPage from "./pages/GraphPage";
import ComparePage from "./pages/ComparePage";
import ReaderPage from "./pages/ReaderPage";
import ShelfPage from "./pages/ShelfPage";
import {
  AppLink,
  navigate,
  useDocumentTitle,
  useLocation,
} from "./lib/routing";
import { SessionProvider, useSession } from "./lib/session";
import { AppearanceProvider } from "./theme/appearance";
import AppearanceMenu from "./theme/AppearanceMenu";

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

function AppShell() {
  const { mode, authenticated, loggingOut, openLogin, logout } = useSession();
  const location = useLocation();
  const queryIndex = location.indexOf("?");
  const pathname =
    queryIndex === -1 ? location : location.slice(0, queryIndex);
  const query =
    queryIndex === -1 ? "" : location.slice(queryIndex + 1);
  const searchParams = new URLSearchParams(query);
  const bookMatch = /^\/books\/([^/]+)(\/graph|\/compare)?\/?$/.exec(pathname);
  const bookId = bookMatch?.[1]
    ? decodePathSegment(bookMatch[1])
    : null;
  const isShelf = pathname === "/" || pathname === "";

  let content;

  if (isShelf) {
    content = <ShelfPage />;
  } else if (bookId && bookMatch?.[2] === "/compare") {
    content = (
      <ComparePage
        key={bookId}
        bookId={bookId}
        anchorId={searchParams.get("anchor") ?? ""}
        leftId={searchParams.get("left") ?? ""}
        rightId={searchParams.get("right") ?? ""}
      />
    );
  } else if (bookId) {
    const BookPage = bookMatch?.[2] ? GraphPage : ReaderPage;
    content = (
      <BookPage
        key={bookId}
        bookId={bookId}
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
            <span className="brand-name">REGYRE</span>
          </AppLink>
          <nav className="header-nav" aria-label="史书导航">
            {bookId && (
              <AppLink className="header-link" href="/">
                返回书架
              </AppLink>
            )}
            <AppearanceMenu />
            {mode === "hosted" && !authenticated && (
              <button
                className="header-link header-session-button"
                type="button"
                onClick={openLogin}
              >
                维护者登录
              </button>
            )}
            {mode === "hosted" && authenticated && (
              <button
                className="header-link header-session-button"
                type="button"
                disabled={loggingOut}
                onClick={() => {
                  void logout();
                }}
              >
                {loggingOut ? "正在退出…" : "退出登录"}
              </button>
            )}
          </nav>
        </div>
      </header>
      {content}
    </div>
  );
}

interface ErrorBoundaryState {
  hasError: boolean;
}

class ErrorBoundary extends Component<{ children: ReactNode }, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error("Unhandled UI error:", error, info.componentStack);
  }

  render(): ReactNode {
    if (this.state.hasError) {
      return (
        <main className="page" id="main-content">
          <section className="state-panel state-panel--error" role="alert">
            <h1>页面渲染出现异常</h1>
            <p>当前界面发生意外错误，请刷新页面或返回书架重试。</p>
            <div className="state-panel__actions">
              <button
                type="button"
                className="button button--primary"
                onClick={() => window.location.reload()}
              >
                刷新页面
              </button>
              <button
                type="button"
                className="button button--secondary"
                onClick={() => {
                  this.setState({ hasError: false });
                  navigate("/");
                }}
              >
                返回书架
              </button>
            </div>
          </section>
        </main>
      );
    }
    return this.props.children;
  }
}

export default function App() {
  return (
    <ErrorBoundary>
      <AppearanceProvider>
        <SessionProvider>
          <AppShell />
        </SessionProvider>
      </AppearanceProvider>
    </ErrorBoundary>
  );
}
