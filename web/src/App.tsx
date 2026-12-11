import { useEffect, useState } from "react";
import logoUrl from "../../logo/transparent-bg/regyre-logo-128.png";
import { fetchBooks, type Book } from "./books";

type BooksState =
  | { status: "loading" }
  | { status: "success"; books: Book[] }
  | { status: "error"; message: string };

const dateFormatter = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric",
  month: "long",
  day: "numeric",
});

function formatUpdatedAt(value: string): string {
  const date = new Date(value);

  if (Number.isNaN(date.getTime())) {
    return "时间未知";
  }

  return dateFormatter.format(date);
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message) {
    return error.message;
  }

  return "读取书架时发生未知错误。";
}

function BooksSkeleton() {
  return (
    <div className="book-list book-list--loading" aria-hidden="true">
      {[0, 1, 2].map((item) => (
        <div className="book-skeleton" key={item}>
          <span className="skeleton-line skeleton-line--title" />
          <span className="skeleton-line skeleton-line--description" />
          <span className="skeleton-line skeleton-line--meta" />
        </div>
      ))}
    </div>
  );
}

interface BooksEmptyProps {
  onRetry: () => void;
}

function BooksEmpty({ onRetry }: BooksEmptyProps) {
  return (
    <section className="state-panel state-panel--empty" aria-labelledby="empty-title">
      <h2 id="empty-title">书架还是空的</h2>
      <p>第一部史书写入本地数据库后，会按最近更新时间出现在这里。</p>
      <button className="action-button" type="button" onClick={onRetry}>
        重新读取
      </button>
    </section>
  );
}

interface BooksErrorProps {
  message: string;
  onRetry: () => void;
}

function BooksError({ message, onRetry }: BooksErrorProps) {
  return (
    <section className="state-panel state-panel--error" role="alert">
      <h2>无法读取书架</h2>
      <p>{message}</p>
      <p className="state-panel__hint">检查本地服务与数据库连接后重试。</p>
      <button
        className="action-button action-button--error"
        type="button"
        onClick={onRetry}
      >
        重新读取
      </button>
    </section>
  );
}

interface BooksListProps {
  books: Book[];
}

function BooksList({ books }: BooksListProps) {
  return (
    <ol className="book-list">
      {books.map((book) => {
        const title = book.title.trim() || "未命名史书";
        const description = book.description.trim() || "暂无介绍。";

        return (
          <li className="book-item" key={book.id}>
            <a
              className="book-link"
              href={`/books/${encodeURIComponent(book.id)}`}
              aria-label={`打开《${title}》`}
            >
              <span className="book-copy">
                <span className="book-title">{title}</span>
                <span className="book-description">{description}</span>
              </span>
              <span className="book-meta">
                <span className="book-updated">
                  最近更新
                  <time dateTime={book.updatedAt}>
                    {formatUpdatedAt(book.updatedAt)}
                  </time>
                </span>
                <span className="book-open" aria-hidden="true">
                  打开史书
                </span>
              </span>
            </a>
          </li>
        );
      })}
    </ol>
  );
}

export default function App() {
  const [requestKey, setRequestKey] = useState(0);
  const [state, setState] = useState<BooksState>({ status: "loading" });

  useEffect(() => {
    const controller = new AbortController();
    setState({ status: "loading" });

    fetchBooks(controller.signal)
      .then((books) => {
        setState({ status: "success", books });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) {
          return;
        }

        setState({ status: "error", message: getErrorMessage(error) });
      });

    return () => {
      controller.abort();
    };
  }, [requestKey]);

  const bookCount = state.status === "success" ? state.books.length : null;

  return (
    <div className="app-shell">
      <a className="skip-link" href="#main-content">
        跳到书架
      </a>
      <header className="site-header">
        <a className="brand" href="/" aria-label="regyre 书架">
          <img
            className="brand-logo"
            src={logoUrl}
            alt=""
            width="44"
            height="44"
          />
          <span className="brand-name">regyre</span>
        </a>
      </header>

      <main className="page" id="main-content">
        <section className="page-intro" aria-labelledby="page-title">
          <h1 id="page-title">本地书架</h1>
        </section>

        <section className="shelf" aria-labelledby="shelf-title">
          <header className="shelf-header">
            <h2 id="shelf-title">全部史书</h2>
            {bookCount !== null && (
              <p className="shelf-count" aria-live="polite">
                {bookCount} 部
              </p>
            )}
          </header>

          <div
            className="shelf-content"
            aria-busy={state.status === "loading"}
            aria-live={state.status === "error" ? "assertive" : "polite"}
          >
            {state.status === "loading" && (
              <>
                <p className="visually-hidden" role="status">
                  正在读取书架。
                </p>
                <BooksSkeleton />
              </>
            )}
            {state.status === "error" && (
              <BooksError
                message={state.message}
                onRetry={() => setRequestKey((value) => value + 1)}
              />
            )}
            {state.status === "success" && state.books.length === 0 && (
              <BooksEmpty
                onRetry={() => setRequestKey((value) => value + 1)}
              />
            )}
            {state.status === "success" && state.books.length > 0 && (
              <BooksList books={state.books} />
            )}
          </div>
        </section>
      </main>
    </div>
  );
}
