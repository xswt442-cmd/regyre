import type { Branch, ChronicleEvent } from "./books";

export function branchName(
  branch: Pick<Branch, "name"> | null | undefined,
): string {
  return branch?.name.trim() || "未命名分支";
}

export function branchLabel(
  branch: Pick<Branch, "name" | "baseline">,
): string {
  const name = branchName(branch);
  return branch.baseline ? `${name}（基线）` : `${name}（推演）`;
}

export function eventTitle(
  event: Pick<ChronicleEvent, "title"> | null | undefined,
): string {
  return event?.title.trim() || "未命名事件";
}

export function eventKindLabel(
  kind: string,
  options?: {
    baselineBranch?: boolean;
    shared?: boolean;
    variant?: "reader" | "compare";
  },
): string {
  if (options?.variant === "compare") {
    const shared = Boolean(options.shared);
    if (kind === "baseline") {
      return shared ? "共享记录" : "基线记录";
    }
    if (kind === "speculation") {
      return shared ? "共享推测" : "推演记录";
    }
    return shared ? "共享事件" : "续写事件";
  }
  if (kind === "baseline") {
    return options?.baselineBranch ? "基线记录" : "共享基线";
  }
  if (kind === "speculation") {
    return "分叉推测";
  }
  return "推演记录";
}
