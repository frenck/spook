import type { TextDocumentChangeEvent } from "vscode";

// The one change that comes from typing. Undo and redo have a reason. They have
// to be able to take what Spook did away for good, so they never count.
export function typedChange({
  contentChanges,
  reason,
}: Pick<TextDocumentChangeEvent, "contentChanges" | "reason">) {
  if (reason === undefined && contentChanges.length === 1)
    return contentChanges[0];
}
