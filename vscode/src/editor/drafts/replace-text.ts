import { Range, workspace, WorkspaceEdit, type TextDocument } from "vscode";

// Puts another text in an editor, as one edit to undo. Typing can get in between
// the edit and its answer, so look at the text again before counting on it.
export function replaceText(doc: TextDocument, text: string) {
  const edit = new WorkspaceEdit();
  edit.replace(
    doc.uri,
    new Range(doc.positionAt(0), doc.positionAt(doc.getText().length)),
    text,
  );
  return workspace.applyEdit(edit);
}
