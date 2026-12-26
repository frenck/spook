import type { TextDocument } from "vscode";

import type { Draft } from "./draft.ts";

// Typing can go on while Home Assistant saves what was there before.
export function editedSince(
  draft: Draft | undefined,
  doc: TextDocument | undefined,
  submitted: string,
) {
  return (
    (!!draft && draft.text !== submitted) ||
    (!!doc && !doc.isClosed && doc.getText() !== submitted)
  );
}
