import { window, type TextDocument } from "vscode";

// Like the Explorer: looking at a row opens a preview, and selecting the same
// row again keeps the tab. An edit keeps it too, but VS Code does that.
export function rowPreview() {
  let last:
    | { row: string; opening: boolean; doc?: TextDocument | undefined }
    | undefined;

  return async function show(
    row: string,
    open: (preview: boolean) => Promise<unknown>,
  ) {
    const again =
      last?.row === row &&
      (last.opening || window.activeTextEditor?.document === last.doc);
    const selected: typeof last = { row, opening: true };
    last = selected;
    try {
      await open(!again);
      selected.doc = window.activeTextEditor?.document;
    } finally {
      selected.opening = false;
    }
  };
}
