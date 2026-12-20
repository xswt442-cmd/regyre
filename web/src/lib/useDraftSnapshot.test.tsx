import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useDraftSnapshot } from "./useDraftSnapshot";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

interface Snap {
  revision: number;
  headId: string | null;
}

const isEqual = (left: Snap, right: Snap) =>
  left.revision === right.revision && left.headId === right.headId;

interface HarnessProps {
  latest: Snap;
  isDirty: boolean;
  canSync?: (snapshot: Snap, latest: Snap) => boolean;
  onSync: (latest: Snap) => void;
  onApi: (api: ReturnType<typeof useDraftSnapshot<Snap>>) => void;
}

function DraftSnapshotHarness({
  latest,
  isDirty,
  canSync,
  onSync,
  onApi,
}: HarnessProps) {
  const api = useDraftSnapshot({
    latest,
    isDirty,
    isEqual,
    canSync,
    onSync,
  });
  onApi(api);
  return null;
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("useDraftSnapshot", () => {
  it("auto-syncs when pristine and freezes snapshot when dirty", () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const onSync = vi.fn();
    let api!: ReturnType<typeof useDraftSnapshot<Snap>>;
    const capture = (next: ReturnType<typeof useDraftSnapshot<Snap>>) => {
      api = next;
    };

    act(() => {
      root.render(
        <DraftSnapshotHarness
          latest={{ revision: 1, headId: "h1" }}
          isDirty={false}
          onSync={onSync}
          onApi={capture}
        />,
      );
    });
    expect(api.snapshot).toEqual({ revision: 1, headId: "h1" });
    expect(api.staleDraft).toBe(false);

    // Pristine auto-sync.
    act(() => {
      root.render(
        <DraftSnapshotHarness
          latest={{ revision: 2, headId: "h2" }}
          isDirty={false}
          onSync={onSync}
          onApi={capture}
        />,
      );
    });
    expect(api.snapshot).toEqual({ revision: 2, headId: "h2" });
    expect(onSync).toHaveBeenCalledWith({ revision: 2, headId: "h2" });

    // Dirty freezes snapshot and flags staleDraft.
    act(() => {
      root.render(
        <DraftSnapshotHarness
          latest={{ revision: 2, headId: "h2" }}
          isDirty={true}
          onSync={onSync}
          onApi={capture}
        />,
      );
    });
    act(() => {
      root.render(
        <DraftSnapshotHarness
          latest={{ revision: 3, headId: "h3" }}
          isDirty={true}
          onSync={onSync}
          onApi={capture}
        />,
      );
    });
    expect(api.snapshot).toEqual({ revision: 2, headId: "h2" });
    expect(api.staleDraft).toBe(true);

    // adoptLatestSnapshot updates snapshot without calling onSync.
    const callsBeforeAdopt = onSync.mock.calls.length;
    act(() => {
      api.adoptLatestSnapshot();
    });
    expect(api.snapshot).toEqual({ revision: 3, headId: "h3" });
    expect(api.staleDraft).toBe(false);
    expect(onSync.mock.calls.length).toBe(callsBeforeAdopt);

    // syncToLatest updates snapshot and invokes onSync.
    act(() => {
      root.render(
        <DraftSnapshotHarness
          latest={{ revision: 4, headId: "h4" }}
          isDirty={true}
          onSync={onSync}
          onApi={capture}
        />,
      );
    });
    act(() => {
      api.syncToLatest();
    });
    expect(api.snapshot).toEqual({ revision: 4, headId: "h4" });
    expect(onSync).toHaveBeenLastCalledWith({ revision: 4, headId: "h4" });

    act(() => {
      root.unmount();
    });
  });

  it("respects canSync predicate before auto-syncing", () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const onSync = vi.fn();
    let api!: ReturnType<typeof useDraftSnapshot<Snap>>;
    const capture = (next: ReturnType<typeof useDraftSnapshot<Snap>>) => {
      api = next;
    };
    const canSync = (snap: Snap, next: Snap) => snap.headId === next.headId;

    act(() => {
      root.render(
        <DraftSnapshotHarness
          latest={{ revision: 1, headId: "h1" }}
          isDirty={false}
          canSync={canSync}
          onSync={onSync}
          onApi={capture}
        />,
      );
    });
    act(() => {
      root.render(
        <DraftSnapshotHarness
          latest={{ revision: 2, headId: "h2" }}
          isDirty={false}
          canSync={canSync}
          onSync={onSync}
          onApi={capture}
        />,
      );
    });
    expect(api.snapshot).toEqual({ revision: 1, headId: "h1" });
    expect(onSync).not.toHaveBeenCalled();

    act(() => {
      root.render(
        <DraftSnapshotHarness
          latest={{ revision: 2, headId: "h1" }}
          isDirty={false}
          canSync={canSync}
          onSync={onSync}
          onApi={capture}
        />,
      );
    });
    expect(api.snapshot).toEqual({ revision: 2, headId: "h1" });
    expect(onSync).toHaveBeenCalledWith({ revision: 2, headId: "h1" });

    act(() => {
      root.unmount();
    });
  });
});
