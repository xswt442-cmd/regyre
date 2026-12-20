import { useCallback, useEffect, useRef, useState } from "react";

interface UseDraftSnapshotOptions<TSnapshot> {
  latest: TSnapshot;
  isDirty: boolean | ((snapshot: TSnapshot) => boolean);
  isEqual: (left: TSnapshot, right: TSnapshot) => boolean;
  canSync?: (snapshot: TSnapshot, latest: TSnapshot) => boolean;
  onSync: (latest: TSnapshot) => void;
}

export function useDraftSnapshot<TSnapshot>({
  latest,
  isDirty,
  isEqual,
  canSync,
  onSync,
}: UseDraftSnapshotOptions<TSnapshot>) {
  const [snapshot, setSnapshot] = useState<TSnapshot>(latest);
  const onSyncRef = useRef(onSync);
  onSyncRef.current = onSync;
  const canSyncRef = useRef(canSync);
  canSyncRef.current = canSync;

  const dirty = typeof isDirty === "function" ? isDirty(snapshot) : isDirty;
  const externallyChanged = !isEqual(snapshot, latest);
  const staleDraft = dirty && externallyChanged;

  useEffect(() => {
    if (
      !dirty &&
      externallyChanged &&
      (canSyncRef.current ? canSyncRef.current(snapshot, latest) : true)
    ) {
      setSnapshot(latest);
      onSyncRef.current(latest);
    }
  }, [dirty, externallyChanged, snapshot, latest]);

  const syncToLatest = useCallback(() => {
    setSnapshot(latest);
    onSyncRef.current(latest);
  }, [latest]);

  const adoptLatestSnapshot = useCallback(() => {
    setSnapshot(latest);
  }, [latest]);

  return {
    snapshot,
    setSnapshot,
    externallyChanged,
    staleDraft,
    syncToLatest,
    adoptLatestSnapshot,
  };
}
