import { useId, useState } from "react";
import {
  exportBook,
  getRequestErrorMessage,
  type BookDetail,
} from "../../lib/books";
import { downloadText, safeFileStem } from "./helpers";

interface ExportCardProps {
  book: BookDetail;
}

export default function ExportCard({ book }: ExportCardProps) {
  const baseId = useId();
  const [exporting, setExporting] = useState<"json" | "markdown" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  async function download(format: "json" | "markdown"): Promise<void> {
    if (exporting) {
      return;
    }

    setExporting(format);
    setError(null);
    setStatus(null);

    try {
      const result = await exportBook(book.id, format);
      const extension = format === "json" ? "json" : "md";
      downloadText(
        result.content,
        result.contentType,
        `${safeFileStem(book.title)}.${extension}`,
      );
      setStatus(format === "json" ? "JSON 已下载。" : "Markdown 已下载。");
    } catch (requestError) {
      setError(getRequestErrorMessage(requestError));
    } finally {
      setExporting(null);
    }
  }

  return (
    <section className="maintenance-card" aria-labelledby={`${baseId}-heading`}>
      <header className="maintenance-card__header">
        <h3 id={`${baseId}-heading`}>导出</h3>
        <span>单书快照</span>
      </header>
      <p className="maintenance-card__copy">
        JSON 保留分支、前驱、事件、来源与显式因果边。Markdown 适合归档和阅读。
      </p>
      <div className="maintenance-actions">
        <button
          className="button button--secondary"
          type="button"
          onClick={() => void download("json")}
          disabled={exporting !== null}
        >
          {exporting === "json" ? "正在导出…" : "导出 JSON"}
        </button>
        <button
          className="button button--secondary"
          type="button"
          onClick={() => void download("markdown")}
          disabled={exporting !== null}
        >
          {exporting === "markdown" ? "正在导出…" : "导出 Markdown"}
        </button>
      </div>

      {error && (
        <p className="status-message status-message--error" role="alert">
          {error}
        </p>
      )}
      {status && (
        <p className="status-message status-message--success" role="status">
          {status}
        </p>
      )}
    </section>
  );
}
