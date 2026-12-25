import {
  type TextDocument,
  type TextDocumentChangeEvent,
  TextDocumentChangeReason,
  type TextEditor,
  window,
  workspace,
} from "vscode";

import type { Change, OwnChanges } from "./own-changes.ts";

// The line somebody finished with Enter, and the one below it.
export type Enter = {
  editor: TextEditor;
  doc: TextDocument;
  line: number;
  // How far VS Code indented the new line, and whether somebody changed that.
  given: number;
  indented?: boolean;
};

// Decides at once whether a line is of any interest, so most of them cost
// nothing. What it returns looks at the document, again after more typing.
export type EnterHelp = (
  enter: Enter,
) => (() => Promise<Change | undefined>) | undefined;

// The line someone just finished with Enter. Enter halfway a line splits it,
// and then neither half is finished.
function finishedLine({
  document: doc,
  contentChanges,
  reason,
}: TextDocumentChangeEvent) {
  // Undo has to be able to take the change away for good.
  if (
    reason === TextDocumentChangeReason.Undo ||
    reason === TextDocumentChangeReason.Redo ||
    contentChanges.length !== 1
  )
    return;
  const [{ text, range }] = contentChanges;
  if (!/^\r?\n[ \t]*$/.test(text)) return;

  const { line } = range.start;
  if (doc.lineAt(line + 1).text.trim()) return;
  return line;
}

// Reverting a file, or reading it again after it changed on disk, can look like
// Enter at the end of it. Only typing leaves something to save. VS Code can tell
// that a moment later than the change.
export async function hasUnsavedText(doc: TextDocument) {
  if (!doc.isDirty) await new Promise((resolve) => setTimeout(resolve));
  return doc.isDirty;
}

// One Enter can call for several changes, like quotes on the line above and a
// dash on the new one. Together they are one step, so one undo takes them away.
export function registerAfterEnter(own: OwnChanges, helps: EnterHelp[]) {
  let latest: Enter | undefined;

  return workspace.onDidChangeTextDocument(async (event) => {
    const { document: doc, contentChanges } = event;
    for (const { range } of contentChanges)
      if (
        latest?.doc === doc &&
        range.start.line === latest.line + 1 &&
        range.start.character < latest.given
      )
        latest.indented = true;

    const editor = window.activeTextEditor;
    if (editor?.document !== doc || editor.selections.length !== 1) return;
    const line = finishedLine(event);
    if (line === undefined) return;

    const [{ text }] = contentChanges;
    const given = text.length - text.lastIndexOf("\n") - 1;
    const enter: Enter = { editor, doc, line, given };
    latest = enter;
    const looks = helps.flatMap((help) => help(enter) ?? []);
    if (!looks.length || !(await hasUnsavedText(doc))) return;

    // Someone typing on makes a change out of date. Look again when it does.
    for (let attempt = 0; attempt < 20; attempt++) {
      const { version } = doc;
      const found = await Promise.all(looks.map((look) => look()));
      if (window.activeTextEditor !== editor || doc.isClosed) return;
      if (doc.version !== version) continue;
      const changes = found.filter((change) => change !== undefined);
      if (!changes.length || (await own.apply(editor, changes))) return;
    }
  });
}
