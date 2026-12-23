import {
  Position,
  Range,
  TextDocumentChangeReason,
  window,
  workspace,
  type TextDocument,
  type TextDocumentChangeEvent,
  type TextEditorEdit,
} from "vscode";
import { finishedLine, hasUnsavedText } from "../line-end/typing.ts";
import { dashColumn, nextLine } from "./enter.ts";

// The line where someone just typed a dash, and nothing else.
function typedDash({
  document: doc,
  contentChanges,
  reason,
}: TextDocumentChangeEvent) {
  if (
    reason === TextDocumentChangeReason.Undo ||
    reason === TextDocumentChangeReason.Redo ||
    contentChanges.length !== 1 ||
    contentChanges[0].text !== "-"
  )
    return;
  const { line } = contentChanges[0].range.start;
  if (/^ +-$/.test(doc.lineAt(line).text)) return line;
}

type Change = { edit: (edit: TextEditorEdit) => void; undoStop: boolean };

function afterEnter(
  doc: TextDocument,
  line: number,
  given: number,
  continues: boolean,
): Change | undefined {
  const next = nextLine(doc.getText(), doc.offsetAt(new Position(line, 0)));
  if (!next) return;
  const { text } = doc.lineAt(line + 1);
  const own = /^ */.exec(text)![0].length;
  // Somebody who changed the indentation already knows where to go on.
  if (own !== given) return;
  const { indent, dash, ends } = next;

  if (dash || ends) {
    // Somebody who typed on already knows what comes next.
    if (!continues || text.trim()) return;
    // The cursor is behind the spaces of the new line. Text goes in there, and
    // spaces that are too many go away in front of it.
    const [from, wanted] = ends
      ? [new Position(line, 0), indent]
      : [new Position(line + 1, 0), indent];
    const cursor = new Position(line + 1, own);
    return {
      undoStop: true,
      edit(edit) {
        edit.delete(new Range(from, cursor));
        edit.insert(cursor, " ".repeat(wanted) + (dash ? "- " : ""));
      },
    };
  }

  if (own >= indent) return;
  return {
    // One undo takes this away together with the Enter.
    undoStop: false,
    edit(edit) {
      edit.insert(new Position(line + 1, own), " ".repeat(indent - own));
    },
  };
}

function afterDash(doc: TextDocument, line: number): Change | undefined {
  const start = new Position(line, 0);
  const indent = dashColumn(doc.getText(), doc.offsetAt(start));
  if (indent === undefined) return;
  const own = /^ */.exec(doc.lineAt(line).text)![0].length;
  const extra = new Range(start, new Position(line, own - indent));
  return { undoStop: true, edit: (edit) => edit.delete(extra) };
}

// Put the cursor where the next line of YAML goes. VS Code only looks at the
// spaces in front of a line, so it stops below a dash instead of below its key,
// and does not know that a text starts behind | or >.
export function registerEnter(
  recognized: (doc: TextDocument) => Promise<boolean>,
) {
  // The line after the last Enter, until Spook is done with it.
  let fresh:
    | { doc: TextDocument; line: number; given: number; touched?: boolean }
    | undefined;

  return workspace.onDidChangeTextDocument(async (event) => {
    const { document: doc } = event;
    for (const { range } of event.contentChanges)
      if (
        fresh?.doc === doc &&
        range.start.line === fresh.line &&
        range.start.character < fresh.given
      )
        fresh.touched = true;

    const editor = window.activeTextEditor;
    if (editor?.document !== doc || editor.selections.length !== 1) return;
    const dash = typedDash(event);
    const finished = dash === undefined ? finishedLine(event) : undefined;
    const line = dash ?? finished;
    if (line === undefined) return;
    // How far VS Code indented the line after Enter, before anyone types on.
    const [{ text: typed }] = event.contentChanges;
    const given = typed.length - typed.lastIndexOf("\n") - 1;
    const next: typeof fresh = { doc, line: line + 1, given };
    if (dash === undefined) fresh = next;

    // The YAML extension of Red Hat sets this to "keep" for everybody. Only
    // "none" is somebody who wants to do it all by hand.
    if (
      workspace
        .getConfiguration("editor", doc)
        .get<string>("autoIndent", "full") === "none"
    )
      return;
    if (!(await hasUnsavedText(doc)) || !(await recognized(doc))) return;
    const continues = workspace
      .getConfiguration("spook.yaml", doc.uri)
      .get("continueLists", true);

    // Someone typing on makes the edit out of date. Look again when it does.
    // Behind a dash, the whole row and its Enter can be there by then.
    const cursorLines = dash === undefined ? [line + 1] : [dash, dash + 1];
    for (let attempt = 0; attempt < 20; attempt++) {
      if (
        window.activeTextEditor !== editor ||
        doc.isClosed ||
        next.touched ||
        !cursorLines.includes(editor.selection.active.line)
      )
        return;
      const change =
        dash === undefined
          ? afterEnter(doc, line, given, continues)
          : afterDash(doc, dash);
      if (!change) return;
      const options = {
        undoStopBefore: change.undoStop,
        undoStopAfter: change.undoStop,
      };
      if (await editor.edit(change.edit, options)) return;
    }
  });
}
