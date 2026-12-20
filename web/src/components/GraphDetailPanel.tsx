import type { RefObject } from "react";
import {
  safeHttpUrl,
  type Branch,
  type CausalEdge,
  type ChronicleEvent,
  type ForkInput,
  type GraphEdge,
} from "../lib/books";
import { branchLabel, eventKindLabel, eventTitle } from "../lib/format";
import { AppLink, bookPath, comparePath } from "../lib/routing";
import ForkForm from "./ForkForm";

interface GraphDetailPanelProps {
  bookId: string;
  isNarrow: boolean;
  canWrite: boolean;
  activeBranch: Branch | null;
  selectedBranch: Branch | null;
  selectedEvent: ChronicleEvent;
  ancestorHypotheses: Branch[];
  forkHypothesis: string;
  selectedCausality: CausalEdge[];
  eventById: Map<string, ChronicleEvent>;
  compareBranches: [string, string] | null;
  forkOpen: boolean;
  detailPanelRef: RefObject<HTMLElement | null>;
  detailHeadingRef: RefObject<HTMLHeadingElement | null>;
  forkButtonRef: RefObject<HTMLButtonElement | null>;
  onClose: () => void;
  onSelectEvent: (eventId: string) => void;
  onToggleFork: () => void;
  onCloseFork: () => void;
  onFork: (input: ForkInput) => Promise<void>;
}

export default function GraphDetailPanel({
  bookId,
  isNarrow,
  canWrite,
  activeBranch,
  selectedBranch,
  selectedEvent,
  ancestorHypotheses,
  forkHypothesis,
  selectedCausality,
  eventById,
  compareBranches,
  forkOpen,
  detailPanelRef,
  detailHeadingRef,
  forkButtonRef,
  onClose,
  onSelectEvent,
  onToggleFork,
  onCloseFork,
  onFork,
}: GraphDetailPanelProps) {
  return (
    <>
      <button
        className="graph-detail-backdrop"
        type="button"
        onClick={onClose}
        aria-hidden="true"
        tabIndex={-1}
      />
      {/* biome-ignore lint/a11y/useAriaPropsSupportedByRole: aside becomes modal dialog on narrow viewports */}
      <aside
        ref={detailPanelRef}
        className="graph-detail"
        role={isNarrow ? "dialog" : undefined}
        aria-modal={isNarrow ? true : undefined}
        aria-labelledby="graph-detail-title"
      >
        <header className="graph-detail__header">
          <div>
            <p className="graph-detail__kind">
              {eventKindLabel(selectedEvent.kind, {
                baselineBranch: activeBranch?.baseline,
              })}
            </p>
            <h2 id="graph-detail-title" ref={detailHeadingRef} tabIndex={-1}>
              {eventTitle(selectedEvent)}
            </h2>
          </div>
          <button
            className="graph-detail__close"
            type="button"
            onClick={onClose}
            aria-label="关闭事件详情"
          >
            ×
          </button>
        </header>

        <div className="graph-detail__body">
          {selectedEvent.displayTime?.trim() && (
            <p className="graph-detail__time">
              {selectedEvent.displayTime.trim()}
            </p>
          )}
          <p className="graph-detail__event-body">{selectedEvent.body}</p>

          <section
            className="graph-detail__context"
            aria-labelledby="graph-context-title"
          >
            <h3 id="graph-context-title">当前分支</h3>
            <p className="graph-detail__branch">
              {activeBranch ? branchLabel(activeBranch) : "未选择分支"}
            </p>
            {activeBranch?.hypothesis.trim() ? (
              <p>{activeBranch.hypothesis.trim()}</p>
            ) : (
              <p className="graph-detail__muted">基线沿已记录事件展开。</p>
            )}
            {selectedBranch && selectedBranch.id !== activeBranch?.id && (
              <p className="graph-detail__muted">
                事件首次记录于 {branchLabel(selectedBranch)}。
              </p>
            )}
            {ancestorHypotheses.length > 0 && (
              <details className="graph-ancestors">
                <summary>祖先假设（{ancestorHypotheses.length}）</summary>
                <ol>
                  {ancestorHypotheses.map((branch) => (
                    <li key={branch.id}>
                      <strong>{branch.name.trim() || "未命名分支"}</strong>
                      <p>{branch.hypothesis.trim()}</p>
                    </li>
                  ))}
                </ol>
              </details>
            )}
          </section>

          {forkHypothesis && (
            <section
              className="graph-detail__hypothesis"
              aria-labelledby="graph-fork-hypothesis-title"
            >
              <h3 id="graph-fork-hypothesis-title">分叉假设</h3>
              <p>{forkHypothesis}</p>
            </section>
          )}

          <section
            className="graph-detail__sources"
            aria-label={`《${eventTitle(selectedEvent)}》的资料来源`}
          >
            <h3>资料来源</h3>
            {selectedEvent.sources.length > 0 ? (
              <ul>
                {selectedEvent.sources.map((source, index) => {
                  const href = safeHttpUrl(source.url);

                  return (
                    <li key={`${selectedEvent.id}-${index}`}>
                      <span>{source.label.trim() || "未命名来源"}</span>
                      {href && (
                        <a href={href} target="_blank" rel="noreferrer">
                          打开来源
                        </a>
                      )}
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="graph-detail__muted">未附来源</p>
            )}
          </section>

          {selectedCausality.length > 0 && (
            <section
              className="graph-detail__causality"
              aria-label="因果关系"
            >
              <h3>因果关系</h3>
              <ul>
                {selectedCausality.map((edge) => (
                  <li
                    key={`${edge.sourceEventId}-${edge.targetEventId}-${edge.explanation}`}
                  >
                    <p className="graph-causal-path">
                      <CausalEndpointButton
                        edge={edge}
                        eventId={edge.sourceEventId}
                        eventById={eventById}
                        onSelect={onSelectEvent}
                      />
                      <span aria-hidden="true">→</span>
                      <CausalEndpointButton
                        edge={edge}
                        eventId={edge.targetEventId}
                        eventById={eventById}
                        onSelect={onSelectEvent}
                      />
                    </p>
                    <p>{edge.explanation}</p>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <div className="graph-detail__actions">
            {canWrite && (
              <button
                ref={forkButtonRef}
                className="button button--secondary"
                type="button"
                onClick={onToggleFork}
                aria-expanded={forkOpen}
                aria-controls={`graph-fork-${selectedEvent.id}`}
              >
                从此事件分叉
              </button>
            )}
            {compareBranches && (
              <AppLink
                className="button button--secondary"
                href={comparePath(
                  bookId,
                  selectedEvent.id,
                  compareBranches[0],
                  compareBranches[1],
                )}
                aria-label={`比较《${eventTitle(selectedEvent)}》之后的两个分支`}
              >
                比较后续
              </AppLink>
            )}
            <AppLink
              className="button button--primary"
              href={bookPath(bookId, activeBranch?.id, selectedEvent.id)}
            >
              在正文中阅读
            </AppLink>
          </div>

          {canWrite && forkOpen && activeBranch && (
            <ForkForm
              bookId={bookId}
              parentBranchId={activeBranch.id}
              event={selectedEvent}
              formId={`graph-fork-${selectedEvent.id}`}
              onFork={onFork}
              onCancel={onCloseFork}
            />
          )}
        </div>
      </aside>
    </>
  );
}

interface CausalEndpointButtonProps {
  edge: GraphEdge;
  eventId: string;
  eventById: Map<string, ChronicleEvent>;
  onSelect: (eventId: string) => void;
}

function CausalEndpointButton({
  edge,
  eventId,
  eventById,
  onSelect,
}: CausalEndpointButtonProps) {
  const event = eventById.get(eventId);
  const isSource = edge.sourceEventId === eventId;

  return (
    <button
      className="graph-causal-link"
      type="button"
      onClick={() => onSelect(eventId)}
      aria-label={`${isSource ? "打开因果来源" : "打开因果目标"}《${
        event ? eventTitle(event) : eventId
      }》`}
    >
      {event ? `《${eventTitle(event)}》` : eventId}
    </button>
  );
}
