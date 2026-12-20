import type { RefObject } from "react";
import type { Branch } from "../lib/books";
import { branchLabel } from "../lib/format";
import { AppLink, graphPath } from "../lib/routing";

interface ReaderHeroProps {
  bookId: string;
  bookTitle: string;
  description: string;
  headingRef: RefObject<HTMLHeadingElement | null>;
  branches: Branch[];
  currentBranch: Branch | null;
  readyBranch: boolean;
  selectedEventId: string | null;
  canWrite: boolean;
  maintenanceOpen: boolean;
  onBranchChange: (branchId: string) => void;
  onCopyLink: () => void;
  onToggleMaintenance: () => void;
}

export default function ReaderHero({
  bookId,
  bookTitle,
  description,
  headingRef,
  branches,
  currentBranch,
  readyBranch,
  selectedEventId,
  canWrite,
  maintenanceOpen,
  onBranchChange,
  onCopyLink,
  onToggleMaintenance,
}: ReaderHeroProps) {
  return (
    <header className="reader-hero">
      <div className="reader-hero__copy">
        <h1 id="reader-title" ref={headingRef} tabIndex={-1}>
          {bookTitle}
        </h1>
        <p>{description}</p>
      </div>

      {/* biome-ignore lint/a11y/useSemanticElements: flex controls group preserves layout */}
      <div className="reader-controls" role="group" aria-label="阅读控制">
        <div className="branch-control">
          <label htmlFor="branch-select">分支</label>
          <select
            className="select"
            id="branch-select"
            name="branch"
            value={currentBranch?.id ?? ""}
            onChange={(event) => onBranchChange(event.target.value)}
          >
            {branches.map((branch) => (
              <option value={branch.id} key={branch.id}>
                {branchLabel(branch)}
              </option>
            ))}
          </select>
        </div>
        <AppLink
          className="button button--secondary"
          href={graphPath(
            bookId,
            currentBranch?.id,
            readyBranch ? selectedEventId : null,
          )}
        >
          关系图
        </AppLink>
        <button
          className="button button--secondary"
          type="button"
          onClick={onCopyLink}
          disabled={!readyBranch}
        >
          复制当前页链接
        </button>
        {canWrite && (
          <button
            className="button button--secondary"
            type="button"
            onClick={onToggleMaintenance}
            aria-expanded={maintenanceOpen}
            aria-controls="book-maintenance-panel"
          >
            {maintenanceOpen ? "收起维护" : "维护史书"}
          </button>
        )}
      </div>
    </header>
  );
}
