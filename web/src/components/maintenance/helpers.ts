import {
  ApiError,
  getRequestErrorMessage,
  type MutationResult,
} from "../../lib/books";

export interface MutationFormProps {
  expectedRevision: number;
  onReload: () => Promise<void>;
  onSaved: (result: MutationResult) => Promise<void>;
}

export function isConflict(error: unknown): boolean {
  return error instanceof ApiError && error.code === "conflict";
}

export function branchDeleteError(error: unknown): string {
  if (error instanceof ApiError && error.code === "conflict") {
    const message = error.message.toLowerCase();

    if (
      message.includes("dependent child") ||
      message.includes("child branches") ||
      message.includes("sub-branch")
    ) {
      return "无法删除分支：该分支仍有子分支依赖，请先删除或迁移子分支。";
    }

    if (
      error.message.trim() &&
      !error.message.includes("history changed") &&
      error.message !== "branch head conflict"
    ) {
      return `无法删除分支：${error.message}`;
    }

    return getRequestErrorMessage(error);
  }

  return getRequestErrorMessage(error);
}

export function isDependencyConflict(error: unknown): boolean {
  if (!(error instanceof ApiError)) {
    return false;
  }

  const message = error.message.toLowerCase();
  return (
    message.includes("dependent child") ||
    message.includes("child branches") ||
    message.includes("sub-branch")
  );
}

export function safeFileStem(title: string): string {
  const invalidFilenameCharacters = '<>:"/\\|?*';
  const stem = Array.from(title.trim(), (character) => {
    const codePoint = character.codePointAt(0) ?? 0;
    return codePoint < 32 || invalidFilenameCharacters.includes(character)
      ? "-"
      : character;
  })
    .join("")
    .replace(/\s+/g, " ")
    .replace(/[. ]+$/g, "")
    .slice(0, 80);

  return stem || "regyre-book";
}

export function downloadText(
  content: string,
  contentType: string,
  filename: string,
): void {
  const blob = new Blob([content], { type: contentType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
