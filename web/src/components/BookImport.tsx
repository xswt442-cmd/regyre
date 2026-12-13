import {
  type ChangeEvent,
  type FormEvent,
  useId,
  useRef,
  useState,
} from "react";
import {
  getRequestErrorMessage,
  importBook,
} from "../lib/books";
import { navigate } from "../lib/routing";
import "../styles/maintenance.css";

interface BookImportProps {
  onCancel: () => void;
}

function localReaderPath(readerUrl: string): string {
  const url = new URL(readerUrl, window.location.origin);

  if (url.origin !== window.location.origin) {
    throw new Error("导入接口返回了其他站点的阅读地址。");
  }

  return `${url.pathname}${url.search}${url.hash}`;
}

export default function BookImport({ onCancel }: BookImportProps) {
  const baseId = useId();
  const submitRef = useRef(false);
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const titleId = `${baseId}-title`;
  const fileId = `${baseId}-file`;
  const hintId = `${baseId}-hint`;

  function selectFile(event: ChangeEvent<HTMLInputElement>): void {
    setFile(event.target.files?.[0] ?? null);
    setError(null);
    setStatus(null);
  }

  async function handleSubmit(
    event: FormEvent<HTMLFormElement>,
  ): Promise<void> {
    event.preventDefault();

    if (submitRef.current) {
      return;
    }

    if (!file) {
      setError("请选择一份 regyre JSON 史书文件。");
      return;
    }

    submitRef.current = true;
    setSubmitting(true);
    setError(null);
    setStatus("正在校验并导入史书…");

    try {
      const text = await file.text();
      let archive: unknown;

      try {
        archive = JSON.parse(text) as unknown;
      } catch (parseError) {
        if (!(parseError instanceof SyntaxError)) {
          throw parseError;
        }

        setError("文件不是有效的 JSON。已保留所选文件，可修正后重试。");
        setStatus(null);
        return;
      }

      const result = await importBook(archive);
      navigate(localReaderPath(result.readerUrl));
    } catch (requestError) {
      setError(getRequestErrorMessage(requestError));
      setStatus(null);
    } finally {
      submitRef.current = false;
      setSubmitting(false);
    }
  }

  return (
    <section className="book-import" aria-labelledby={titleId}>
      <header className="book-import__header">
        <div>
          <h2 id={titleId}>导入史书</h2>
          <p>
            导入会创建一部新史书，并为分支、事件和引用分配新的 ID。
          </p>
        </div>
        <button
          className="text-button"
          type="button"
          onClick={onCancel}
          disabled={submitting}
        >
          取消导入
        </button>
      </header>

      <form
        className="book-import__form"
        onSubmit={handleSubmit}
        aria-busy={submitting}
        noValidate
      >
        <div className="field">
          <label htmlFor={fileId}>史书 JSON 文件</label>
          <input
            className="input book-import__file"
            id={fileId}
            name="archive"
            type="file"
            accept="application/json,.json"
            onChange={selectFile}
            aria-describedby={hintId}
            disabled={submitting}
          />
          <p className="field-hint" id={hintId}>
            支持格式 <code>regyre.book.v1</code>。导入后的史书默认为私密。
          </p>
        </div>

        {file && (
          <p className="book-import__file-name">
            已选择 <strong>{file.name}</strong>
          </p>
        )}

        {error && (
          <p className="status-message status-message--error" role="alert">
            {error}
          </p>
        )}

        {status && (
          <p className="status-message" role="status">
            {status}
          </p>
        )}

        <div className="form-actions">
          <button
            className="button button--primary"
            type="submit"
            disabled={submitting || !file}
          >
            {submitting ? "正在导入…" : "校验并导入"}
          </button>
          <button
            className="button button--quiet"
            type="button"
            onClick={onCancel}
            disabled={submitting}
          >
            返回书架
          </button>
        </div>
      </form>
    </section>
  );
}
