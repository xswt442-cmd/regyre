import {
  type FormEvent,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import BookImport from "../components/BookImport";
import {
  createBook,
  fetchBooks,
  getRequestErrorMessage,
  type Book,
} from "../lib/books";
import {
  AppLink,
  bookPath,
  getLocationSnapshot,
  navigate,
  readLastLocation,
  useDocumentTitle,
} from "../lib/routing";
import { useSession } from "../lib/session";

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

function shelfBookPath(book: Book): string {
  const savedLocation = readLastLocation(book.id);

  return bookPath(
    book.id,
    savedLocation?.branch ?? book.baselineBranchId,
    savedLocation?.event,
  );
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

interface BooksErrorProps {
  message: string;
  onRetry: () => void;
}

function BooksError({ message, onRetry }: BooksErrorProps) {
  return (
    <section className="state-panel state-panel--error" role="alert">
      <h2>无法读取书架</h2>
      <p>{message}</p>
      <p className="state-panel__hint">
        检查服务与数据库连接后重试。
      </p>
      <button
        className="button button--danger"
        type="button"
        onClick={onRetry}
      >
        重新读取
      </button>
    </section>
  );
}

interface BooksEmptyProps {
  canWrite: boolean;
  onCreate: () => void;
  onImport: () => void;
}

function BooksEmpty({ canWrite, onCreate, onImport }: BooksEmptyProps) {
  if (!canWrite) {
    return (
      <section
        className="state-panel state-panel--empty"
        aria-labelledby="empty-title"
      >
        <h2 id="empty-title">暂无公开史书</h2>
      </section>
    );
  }

  return (
    <section
      className="state-panel state-panel--empty"
      aria-labelledby="empty-title"
    >
      <h2 id="empty-title">书架还是空的</h2>
      <p>先建一部史书，再从第一条基线记录开始。</p>
      <div className="state-panel__actions">
        <button
          className="button button--primary"
          type="button"
          onClick={onCreate}
        >
          新建史书
        </button>
        <button
          className="button button--secondary"
          type="button"
          onClick={onImport}
        >
          导入史书（JSON）
        </button>
      </div>
    </section>
  );
}

interface BooksListProps {
  books: Book[];
  canWrite: boolean;
}

function BooksList({ books, canWrite }: BooksListProps) {
  const savedPaths = useMemo(
    () => new Map(books.map((book) => [book.id, shelfBookPath(book)])),
    [books],
  );
  return (
    <ol className="book-list">
      {books.map((book) => {
        const title = book.title.trim() || "未命名史书";
        const description = book.description.trim() || "暂无介绍。";
        const latest = book.latestAppend;

        return (
          <li className="book-item" key={book.id}>
            <AppLink
              className="book-link"
              href={savedPaths.get(book.id) ?? bookPath(book.id, book.baselineBranchId)}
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
                  继续阅读
                </span>
              </span>
            </AppLink>
            <div className="book-latest">
              {latest ? (
                <>
                  <span>最近续写</span>
                  <AppLink href={bookPath(book.id, latest.branchId, latest.eventId)}>
                    {latest.branchName} · {latest.eventTitle}
                  </AppLink>
                </>
              ) : (
                <AppLink href={bookPath(book.id, book.baselineBranchId)}>
                  {canWrite ? "打开基线，查看或录入事件" : "查看基线事件"}
                </AppLink>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

interface CreateBookFormProps {
  title: string;
  description: string;
  titleError: string | null;
  requestError: string | null;
  submitting: boolean;
  onTitleChange: (value: string) => void;
  onDescriptionChange: (value: string) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

function CreateBookForm({
  title,
  description,
  titleError,
  requestError,
  submitting,
  onTitleChange,
  onDescriptionChange,
  onSubmit,
  onCancel,
}: CreateBookFormProps) {
  const titleId = useId();
  const descriptionId = useId();
  const titleErrorId = useId();
  const descriptionHintId = useId();

  return (
    <section className="create-panel" aria-labelledby="create-book-title">
      <header className="create-panel__header">
        <h2 id="create-book-title">新建史书</h2>
        <p>建立一部史书和它的空基线，随后录入第一条事件。</p>
      </header>

      <form
        className="create-form"
        name="create-book"
        onSubmit={onSubmit}
        aria-labelledby="create-book-title"
        aria-busy={submitting}
        noValidate
      >
        <div className="form-grid">
          <div className="field">
            <label htmlFor={titleId}>史书标题</label>
            <input
              // biome-ignore lint/a11y/noAutofocus: user explicitly opened the create book form
              autoFocus
              className="input"
              id={titleId}
              name="title"
              value={title}
              onChange={(event) => onTitleChange(event.target.value)}
              aria-invalid={Boolean(titleError)}
              aria-describedby={titleError ? titleErrorId : undefined}
              autoComplete="off"
            />
            {titleError && (
              <p className="field-error" id={titleErrorId}>
                {titleError}
              </p>
            )}
          </div>

          <div className="field">
            <label htmlFor={descriptionId}>史书介绍</label>
            <textarea
              className="textarea textarea--short"
              id={descriptionId}
              name="description"
              value={description}
              onChange={(event) => onDescriptionChange(event.target.value)}
              aria-describedby={descriptionHintId}
              rows={3}
            />
            <p className="field-hint" id={descriptionHintId}>
              可选。写明范围、主题或你希望持续追踪的问题。
            </p>
          </div>
        </div>

        {requestError && (
          <p className="status-message status-message--error" role="alert">
            {requestError}
          </p>
        )}

        <div className="form-actions">
          <button
            className="button button--primary"
            type="submit"
            disabled={submitting}
          >
            {submitting ? "正在创建…" : "创建史书"}
          </button>
          <button
            className="button button--quiet"
            type="button"
            onClick={onCancel}
            disabled={submitting}
          >
            取消建书
          </button>
        </div>
      </form>
    </section>
  );
}

export default function ShelfPage() {
  const { mode, canWrite, authenticated } = useSession();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const submitRef = useRef(false);
  const [requestKey, setRequestKey] = useState(0);
  const [state, setState] = useState<BooksState>({ status: "loading" });
  const [createOpen, setCreateOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [titleError, setTitleError] = useState<string | null>(null);
  const [createError, setCreateError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useDocumentTitle("书架 · regyre");

  useEffect(() => {
    headingRef.current?.focus();
  }, []);

  useEffect(() => {
    void requestKey;
    void authenticated;
    const controller = new AbortController();
    setState({ status: "loading" });

    fetchBooks(controller.signal)
      .then((books) => {
        if (controller.signal.aborted) {
          return;
        }
        setState({ status: "success", books });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) {
          return;
        }

        setState({
          status: "error",
          message: getRequestErrorMessage(error),
        });
      });

    return () => {
      controller.abort();
    };
  }, [requestKey, authenticated]);

  function openCreateForm(): void {
    setImportOpen(false);
    setCreateOpen(true);
    setTitleError(null);
    setCreateError(null);
  }

  function closeCreateForm(): void {
    if (submitting) {
      return;
    }

    setCreateOpen(false);
    setTitleError(null);
    setCreateError(null);
  }

  function openImportForm(): void {
    setCreateOpen(false);
    setImportOpen(true);
  }

  function closeImportForm(): void {
    setImportOpen(false);
  }

  function handleCreate(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();

    if (submitRef.current) {
      return;
    }

    const cleanTitle = title.trim();

    if (!cleanTitle) {
      setTitleError("请填写史书标题。");
      setCreateError(null);
      return;
    }

    submitRef.current = true;
    setSubmitting(true);
    setTitleError(null);
    setCreateError(null);

    const requestLocation = getLocationSnapshot();
    createBook(cleanTitle, description.trim())
      .then((book) => {
        if (getLocationSnapshot() === requestLocation) {
          navigate(bookPath(book.id, book.baselineBranchId));
        }
      })
      .catch((error: unknown) => {
        setCreateError(getRequestErrorMessage(error));
      })
      .finally(() => {
        submitRef.current = false;
        setSubmitting(false);
      });
  }

  const bookCount = state.status === "success" ? state.books.length : null;
  const showEmpty =
    state.status === "success" &&
    state.books.length === 0 &&
    !createOpen &&
    !importOpen;

  return (
    <main className="page page--shelf" id="main-content">
      <section className="shelf-intro" aria-labelledby="page-title">
        <h1 id="page-title" ref={headingRef} tabIndex={-1}>
          {mode === "hosted"
            ? canWrite
              ? "托管书架"
              : "公开书架"
            : "本地书架"}
        </h1>
        <p>
          把事件、日期与资料来源写在一起。每条记录保留稳定身份，供之后回看与续写。
        </p>
      </section>

      {canWrite && createOpen && (
        <CreateBookForm
          title={title}
          description={description}
          titleError={titleError}
          requestError={createError}
          submitting={submitting}
          onTitleChange={(value) => {
            setTitle(value);
            if (titleError && value.trim()) {
              setTitleError(null);
            }
          }}
          onDescriptionChange={setDescription}
          onSubmit={handleCreate}
          onCancel={closeCreateForm}
        />
      )}

      {canWrite && importOpen && <BookImport onCancel={closeImportForm} />}

      <section className="shelf" aria-labelledby="shelf-title">
        <header className="shelf-header">
          <div className="shelf-title-group">
            <h2 id="shelf-title">{canWrite ? "全部史书" : "公开史书"}</h2>
            {bookCount !== null && (
              <p className="shelf-count" aria-live="polite">
                {bookCount} 部
              </p>
            )}
          </div>
          {canWrite && !createOpen && !importOpen && !showEmpty && (
            <div className="shelf-actions">
              <button
                className="button button--secondary"
                type="button"
                onClick={openImportForm}
              >
                导入史书（JSON）
              </button>
              <button
                className="button button--primary"
                type="button"
                onClick={openCreateForm}
              >
                新建史书
              </button>
            </div>
          )}
        </header>

        <div
          className="shelf-content"
          aria-busy={state.status === "loading"}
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
          {showEmpty && (
            <BooksEmpty
              canWrite={canWrite}
              onCreate={openCreateForm}
              onImport={openImportForm}
            />
          )}
          {state.status === "success" &&
            state.books.length > 0 &&
            !createOpen &&
            !importOpen && <BooksList books={state.books} canWrite={canWrite} />}
        </div>
      </section>
    </main>
  );
}
