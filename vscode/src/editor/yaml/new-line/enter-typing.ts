import {
  Position,
  type TextDocument,
  type TextDocumentChangeEvent,
  window,
  workspace,
} from "vscode";

import { leadingSpaces } from "../lines.ts";
import {
  type Enter,
  type EnterHelp,
  hasUnsavedText,
} from "../typing/after-enter.ts";
import type { Change, OwnChanges } from "../typing/own-changes.ts";
import { typedChange } from "../typing/typed-change.ts";
import { dashColumn, nextLine } from "./enter.ts";

// The line where a dash was just typed, and nothing else is on it.
function typedDash(event: TextDocumentChangeEvent) {
  const change = typedChange(event);
  if (change?.text !== "-") return;
  const { line } = change.range.start;
  if (/^ +-$/.test(event.document.lineAt(line).text)) return line;
}

// The YAML extension of Red Hat sets this to "keep", so that says nothing about
// what the user wants. With "none", they chose to indent by hand.
function indents(doc: TextDocument) {
  return (
    workspace
      .getConfiguration("editor", doc)
      .get<string>("autoIndent", "full") !== "none"
  );
}

function afterEnter(
  { doc, line, given }: Enter,
  continues: boolean,
  own: OwnChanges,
): Change | undefined {
  const start = doc.offsetAt(new Position(line, 0));
  const next = nextLine(doc.getText(), start);
  if (!next) return;
  const { text } = doc.lineAt(line + 1);
  const spaces = leadingSpaces(text);
  // The person typing changed the indentation, so they know where to go on.
  if (spaces !== given) return;
  const { indent, dash, ends } = next;
  const below = doc.offsetAt(new Position(line + 1, 0));
  // The cursor is behind the spaces of the new line. Text goes in there.
  const cursor = below + spaces;

  if (dash || ends) {
    const spot = { start, end: doc.offsetAt(doc.lineAt(line).range.end) };
    // When there is more on the line, the person typing knows what comes next.
    if (!continues || text.trim() || own.undone(doc, spot)) return;
    // Spaces that are too many go away in front of the cursor.
    return {
      help: ends ? "listEnd" : "nextItem",
      edits: [
        { start: ends ? start : below, end: cursor, text: "" },
        {
          start: cursor,
          end: cursor,
          text: " ".repeat(indent) + (dash ? "- " : ""),
        },
      ].filter((edit) => edit.text || edit.start < edit.end),
      spot,
    };
  }

  if (spaces >= indent) return;
  // Like the indentation of VS Code, this goes away together with the Enter.
  return {
    edits: [{ start: cursor, end: cursor, text: " ".repeat(indent - spaces) }],
  };
}

// Put the cursor where the next line of YAML goes. VS Code only looks at the
// spaces in front of a line, so it stops below a dash instead of below its key,
// and does not know that a text starts behind | or >.
export function startsLines(
  recognized: (doc: TextDocument) => Promise<boolean>,
  own: OwnChanges,
): EnterHelp {
  return (enter) => {
    const { editor, doc, line } = enter;
    if (!indents(doc)) return;
    const continues = workspace
      .getConfiguration("spook.typing", doc.uri)
      .get("newLines", true);

    return async () => {
      if (
        !(await recognized(doc)) ||
        enter.indented ||
        editor.selection.active.line !== line + 1
      )
        return;
      return afterEnter(enter, continues, own);
    };
  };
}

function afterDash(doc: TextDocument, line: number): Change | undefined {
  const start = doc.offsetAt(new Position(line, 0));
  const indent = dashColumn(doc.getText(), start);
  if (indent === undefined) return;
  const spaces = leadingSpaces(doc.lineAt(line).text);
  return {
    help: "dash",
    edits: [{ start, end: start + spaces - indent, text: "" }],
  };
}

// A dash behind the last key of a row starts the next row, so it goes below
// the dash of this one.
export function registerDashes(
  recognized: (doc: TextDocument) => Promise<boolean>,
  own: OwnChanges,
) {
  return workspace.onDidChangeTextDocument(async (event) => {
    const { document: doc } = event;
    const editor = window.activeTextEditor;
    if (editor?.document !== doc || editor.selections.length !== 1) return;
    const line = typedDash(event);
    if (line === undefined || !indents(doc)) return;
    if (!(await hasUnsavedText(doc)) || !(await recognized(doc))) return;

    // More typing makes the edit out of date. Look again when it does.
    // The whole row and its Enter can be there by then.
    for (let attempt = 0; attempt < 20; attempt++) {
      if (
        window.activeTextEditor !== editor ||
        doc.isClosed ||
        ![line, line + 1].includes(editor.selection.active.line)
      )
        return;
      const change = afterDash(doc, line);
      if (!change || (await own.apply(editor, [change]))) return;
    }
  });
}
