import type { Branch, ChronicleEvent } from "./books";

export function branchLabel(
  branch: Pick<Branch, "name"> | null | undefined,
): string {
  return branch?.name.trim() || "未命名分支";
}

export function eventTitle(
  event: Pick<ChronicleEvent, "title"> | null | undefined,
): string {
  return event?.title.trim() || "未命名事件";
}

export function eventKindLabel(
  kind: string,
  options?: { baseline?: boolean; shared?: boolean },
): string {
  if (kind === "baseline") {
    return "基线事件";
  }
  if (options?.shared) {
    return "共享事件";
  }
  if (options?.baseline) {
    return "基线事件";
  }
  return "推演事件";
}
