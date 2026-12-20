import { useId } from "react";
import type { BookDetail, Branch, MutationResult } from "../lib/books";
import "../styles/maintenance.css";
import BookEditForm from "./maintenance/BookEditForm";
import BranchEditForm from "./maintenance/BranchEditForm";
import DeleteCard from "./maintenance/DeleteCard";
import ExportCard from "./maintenance/ExportCard";

interface BookMaintenanceProps {
  book: BookDetail;
  branch: Branch;
  onClose: () => void;
  onReload: () => Promise<void>;
  onBranchDeleted: () => Promise<void>;
  onBookDeleted: () => Promise<void>;
}

export default function BookMaintenance({
  book,
  branch,
  onClose,
  onReload,
  onBranchDeleted,
  onBookDeleted,
}: BookMaintenanceProps) {
  const headingId = useId();

  async function handleSaved(_result: MutationResult): Promise<void> {
    await onReload();
  }

  return (
    <section className="book-maintenance" aria-labelledby={headingId}>
      <header className="book-maintenance__header">
        <div>
          <h2 id={headingId}>维护史书</h2>
          <p>
            当前内容版本 <strong>{book.revision}</strong>。所有修改都会在服务端核对版本。
          </p>
        </div>
        <button
          className="button button--quiet"
          type="button"
          onClick={onClose}
        >
          收起维护
        </button>
      </header>

      <div className="book-maintenance__grid">
        <BookEditForm
          key={`book-${book.id}`}
          book={book}
          expectedRevision={book.revision}
          onReload={onReload}
          onSaved={handleSaved}
        />
        <BranchEditForm
          key={`branch-${branch.id}`}
          bookId={book.id}
          branch={branch}
          expectedRevision={book.revision}
          onReload={onReload}
          onSaved={handleSaved}
        />
        <ExportCard book={book} />
        <DeleteCard
          key={`delete-${book.id}-${branch.id}`}
          book={book}
          branch={branch}
          onReload={onReload}
          onBranchDeleted={onBranchDeleted}
          onBookDeleted={onBookDeleted}
        />
      </div>
    </section>
  );
}
