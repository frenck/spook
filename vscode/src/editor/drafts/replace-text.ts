import { type TextDocument, workspace, WorkspaceEdit } from "vscode";

import { rangeOf } from "../yaml/ranges.ts";

// Puts another text in an editor, as one edit to undo. Typing can get in between
// the edit and its answer, so look at the text again before counting on it.
export function replaceText(doc: TextDocument, text: string) {
  const edit = new WorkspaceEdit();
  edit.replace(
    doc.uri,
    rangeOf(doc, { start: 0, end: doc.getText().length }),
    text,
  );
  return workspace.applyEdit(edit);
}
