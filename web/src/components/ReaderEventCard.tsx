import {
  safeHttpUrl,
  type BranchDetail,
  type CausalEdge,
  type ChronicleEvent,
  type ForkInput,
  type MutationResult,
} from "../lib/books";
import { eventKindLabel, eventTitle } from "../lib/format";
import { AppLink, bookPath, comparePath } from "../lib/routing";
import EventEditForm from "./EventEditForm";
import ForkForm from "./ForkForm";

interface ReaderEventCardProps {
  bookId: string;
  readyBranch: BranchDetail;
  event: ChronicleEvent;
  eventById: Map<string, ChronicleEvent>;
  relatedCausality: CausalEdge[];
  compareBranches: [string, string] | null;
  isSelected: boolean;
  canWrite: boolean;
  forkOpen: boolean;
  editOpen: boolean;
  onCopyLink: (eventId: string) => void;
  onToggleEdit: (eventId: string) => void;
  onToggleFork: (eventId: string) => void;
  onFork: (input: ForkInput) => Promise<void>;
  onCancelFork: () => void;
  onEventUpdated: (result: MutationResult) => Promise<void>;
  onReload: () => Promise<void>;
  onCancelEdit: () => void;
}

export default function ReaderEventCard({
  bookId,
  readyBranch,
  event,
  eventById,
  relatedCausality,
  compareBranches,
  isSelected,
  canWrite,
  forkOpen,
  editOpen,
  onCopyLink,
  onToggleEdit,
  onToggleFork,
  onFork,
  onCancelFork,
  onEventUpdated,
  onReload,
  onCancelEdit,
}: ReaderEventCardProps) {
  const title = eventTitle(event);
  const isSpeculation = event.kind === "speculation";
  const forkFormId = `fork-${event.id}`;
  const editFormId = `edit-${event.id}`;
  const forkHypothesis =
    readyBranch.branch.forkEventId === event.id
      ? readyBranch.branch.hypothesis.trim()
      : "";
  const eventClasses = [
    "event-item",
    isSelected ? "event-item--selected" : "",
    isSpeculation ? "event-item--speculation" : "event-item--baseline",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <li className={eventClasses} id={`event-${event.id}`}>
      <article>
        <header className="event-heading">
          <div className="event-heading__main">
            <p
              className={`event-kind ${
                isSpeculation
                  ? "event-kind--speculation"
                  : "event-kind--baseline"
              }`}
            >
              {eventKindLabel(event.kind, {
                baselineBranch: readyBranch.branch.baseline,
              })}
            </p>
            <h3>
              <AppLink
                className="event-title-link"
                scroll={false}
                href={bookPath(bookId, readyBranch.branch.id, event.id)}
                aria-current={isSelected ? "location" : undefined}
              >
                {title}
              </AppLink>
            </h3>
          </div>
          {event.displayTime?.trim() && (
            <span className="event-time">{event.displayTime.trim()}</span>
          )}
        </header>

        <p className="event-body">{event.body}</p>

        {forkHypothesis && (
          <section
            className="event-hypothesis"
            aria-labelledby={`fork-hypothesis-${event.id}`}
          >
            <h4 id={`fork-hypothesis-${event.id}`}>分叉假设</h4>
            <p>{forkHypothesis}</p>
          </section>
        )}

        {relatedCausality.length > 0 && (
          <section
            className="event-causality"
            aria-label={`《${title}》的因果关系`}
          >
            <h4>因果关系</h4>
            <ul>
              {relatedCausality.map((edge) => {
                const source = eventById.get(edge.sourceEventId);
                const target = eventById.get(edge.targetEventId);

                return (
                  <li
                    key={`${edge.sourceEventId}-${edge.targetEventId}-${edge.explanation}`}
                  >
                    <p className="causal-path">
                      {source ? (
                        <AppLink
                          scroll={false}
                          href={bookPath(
                            bookId,
                            readyBranch.branch.id,
                            source.id,
                          )}
                        >
                          《{eventTitle(source)}》
                        </AppLink>
                      ) : (
                        <span>{edge.sourceEventId}</span>
                      )}
                      <span aria-hidden="true">→</span>
                      {target ? (
                        <AppLink
                          scroll={false}
                          href={bookPath(
                            bookId,
                            readyBranch.branch.id,
                            target.id,
                          )}
                        >
                          《{eventTitle(target)}》
                        </AppLink>
                      ) : (
                        <span>{edge.targetEventId}</span>
                      )}
                    </p>
                    <p>{edge.explanation}</p>
                  </li>
                );
              })}
            </ul>
          </section>
        )}

        <footer className="event-footer">
          <div>
            {event.sources.length > 0 ? (
              <ul
                className="source-list"
                aria-label={`《${title}》的资料来源`}
              >
                {event.sources.map((source, sourceIndex) => {
                  const href = safeHttpUrl(source.url);
                  const label = source.label.trim() || "未命名来源";

                  return (
                    <li
                      className="source-item"
                      key={`${event.id}-${sourceIndex}`}
                    >
                      <span>{label}</span>
                      {href && (
                        <a
                          className="source-link"
                          href={href}
                          target="_blank"
                          rel="noreferrer"
                        >
                          打开来源
                        </a>
                      )}
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="source-empty">未附来源</p>
            )}
          </div>
          <div className="event-actions">
            <button
              className="text-button"
              type="button"
              onClick={() => onCopyLink(event.id)}
              aria-label={`复制《${title}》链接`}
            >
              复制链接
            </button>
            {canWrite && (
              <button
                className="text-button"
                type="button"
                onClick={() => onToggleEdit(event.id)}
                aria-label={`修订《${title}》`}
                aria-expanded={editOpen}
                aria-controls={editOpen ? editFormId : undefined}
              >
                修订事件
              </button>
            )}
            {canWrite && (
              <button
                className="text-button"
                type="button"
                onClick={() => onToggleFork(event.id)}
                aria-label={`从《${title}》分叉`}
                aria-expanded={forkOpen}
                aria-controls={forkOpen ? forkFormId : undefined}
              >
                从此事件分叉
              </button>
            )}
            {compareBranches && (
              <AppLink
                className="text-button"
                href={comparePath(
                  bookId,
                  event.id,
                  compareBranches[0],
                  compareBranches[1],
                )}
                aria-label={`比较《${title}》之后的两个分支`}
              >
                比较后续
              </AppLink>
            )}
          </div>
        </footer>

        {forkOpen && (
          <ForkForm
            bookId={bookId}
            parentBranchId={readyBranch.branch.id}
            event={event}
            formId={forkFormId}
            onFork={onFork}
            onCancel={onCancelFork}
          />
        )}
        {editOpen && (
          <EventEditForm
            key={event.id}
            formId={editFormId}
            bookId={bookId}
            branchId={readyBranch.branch.id}
            event={event}
            expectedRevision={readyBranch.revision}
            expectedHeadId={readyBranch.branch.headEventId}
            onUpdated={onEventUpdated}
            onReload={onReload}
            onCancel={onCancelEdit}
          />
        )}
      </article>
    </li>
  );
}
