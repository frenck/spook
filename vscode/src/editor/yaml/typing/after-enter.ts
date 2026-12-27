import {
  type TextDocument,
  type TextDocumentChangeEvent,
  type TextEditor,
  window,
  workspace,
} from "vscode";

import type { Change, OwnChanges } from "./own-changes.ts";
import { typedChange } from "./typed-change.ts";

// The line that Enter finished, and the one below it.
export type Enter = {
  editor: TextEditor;
  doc: TextDocument;
  line: number;
  // How far VS Code indented the new line, and whether that changed since.
  given: number;
  indented?: boolean;
  // The line of the cursor, which moves on with every next Enter.
  below: number;
  // Undone, or no longer on this line.
  over?: boolean;
};

// Decides at once whether a line is of any interest, so most of them cost
// nothing. What it returns looks at the document, again after more typing.
export type EnterHelp = (
  enter: Enter,
) => (() => Promise<Change | undefined>) | undefined;

// The line that this change finished with Enter. Enter halfway a line splits
// it, and then neither half is finished.
function finishedLine(event: TextDocumentChangeEvent) {
  const change = typedChange(event);
  if (!change || !/^\r?\n[ \t]*$/.test(change.text)) return;

  const { line } = change.range.start;
  if (event.document.lineAt(line + 1).text.trim()) return;
  return line;
}

// VS Code tells about a change first. Where the cursor is now, and that there is
// something to save, comes right behind it.
async function toldBy(isTold: () => boolean | undefined) {
  for (let wait = 0; wait < 10 && !isTold(); wait++)
    await new Promise((resolve) => setTimeout(resolve, wait));
  return isTold();
}

// Keeps up with what happens to the text while the help for an Enter waits.
function follow(enter: Enter, event: TextDocumentChangeEvent) {
  if (event.reason !== undefined) enter.over = true;

  for (const { range, text } of event.contentChanges) {
    const { line, character } = range.start;
    if (line === enter.line + 1 && character < enter.given)
      enter.indented = true;

    const added = text.split("\n").length - 1 - (range.end.line - line);
    if (added && line <= enter.line) enter.over = true;
    else if (line <= enter.below) enter.below += added;
  }
}

// Reverting a file, or reading it again after it changed on disk, can look like
// Enter at the end of it. Only typing leaves something to save.
export function hasUnsavedText(doc: TextDocument) {
  return toldBy(() => doc.isDirty);
}

// One Enter can call for several changes, like quotes on the line above and a
// dash on the new one. Together they are one step, so one undo takes them away.
export function registerAfterEnter(own: OwnChanges, helps: EnterHelp[]) {
  const waiting = new Set<Enter>();

  async function help(enter: Enter) {
    const { editor, doc } = enter;
    const looks = helps.flatMap((help) => help(enter) ?? []);
    if (!looks.length || !(await hasUnsavedText(doc))) return;

    // Another extension can add a line break too. The cursor tells whether this
    // is an Enter that somebody just pressed.
    const isAt = () =>
      !enter.over &&
      !doc.isClosed &&
      window.activeTextEditor === editor &&
      editor.selection.active.line === enter.below;

    // More typing makes a change out of date. Look again when it does.
    for (let attempt = 0; attempt < 20; attempt++) {
      if (!(await toldBy(() => enter.over || isAt())) || enter.over) return;
      const { version } = doc;
      const found = await Promise.all(looks.map((look) => look()));
      if (doc.version !== version) continue;
      if (!isAt()) return;
      const changes = found.filter((change) => change !== undefined);
      if (!changes.length || (await own.apply(editor, changes))) return;
    }
  }

  return workspace.onDidChangeTextDocument(async (event) => {
    const { document: doc, contentChanges } = event;
    for (const enter of waiting) if (enter.doc === doc) follow(enter, event);

    const editor = window.activeTextEditor;
    if (editor?.document !== doc || editor.selections.length !== 1) return;
    const line = finishedLine(event);
    if (line === undefined) return;

    const [{ text }] = contentChanges;
    const given = text.length - text.lastIndexOf("\n") - 1;
    const enter: Enter = { editor, doc, line, given, below: line + 1 };
    waiting.add(enter);
    try {
      await help(enter);
    } finally {
      waiting.delete(enter);
    }
  });
}
