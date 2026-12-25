import {
  commands,
  Disposable,
  Position,
  Range,
  type TextDocument,
  type TextEditor,
  window,
} from "vscode";

import { setContext } from "../../../context-key.ts";
import { cachedAnalysis } from "../../configuration/sections.ts";
import { column } from "../../yaml/spans.ts";
import { textBlock, toggleComment } from "./comment.ts";

// The cursor moves a lot more often than the text changes.
const linesOf = cachedAnalysis((doc) => doc.getText().split(/\r?\n/));

// The template the lines of every cursor are in, or nothing when one of them
// is somewhere else.
function templates(doc: TextDocument, editor: TextEditor) {
  const lines = linesOf(doc);
  const found = editor.selections.map(({ start, end }) => {
    const block = textBlock(lines, start.line);
    // Whole lines end at the start of the next one, which is not selected.
    const last =
      end.line > start.line && !end.character ? end.line - 1 : end.line;
    if (!block || last > block.last) return;
    const text = lines.slice(block.first, block.last + 1);
    return text.some((line) => /\{[{%#]/.test(line))
      ? { first: block.first, text: text.join("\n"), from: start.line, last }
      : undefined;
  });
  return found.every((item) => item !== undefined) ? found : undefined;
}

export function registerTemplateComments(
  recognized: (doc: TextDocument) => Promise<boolean>,
) {
  let shown = false;
  let revision = 0;

  // The key only belongs to Spook inside a template. Everywhere else it stays
  // with VS Code.
  async function update() {
    const request = ++revision;
    const editor = window.activeTextEditor;
    const doc = editor?.document;
    const inside =
      !!editor &&
      !!doc &&
      /\.ya?ml$/.test(doc.uri.path) &&
      !!templates(doc, editor) &&
      (await recognized(doc));
    if (request !== revision || inside === shown) return;
    shown = inside;
    void setContext("spook.templateBlock", inside);
  }

  async function toggle() {
    const editor = window.activeTextEditor;
    if (!editor) return;
    const { document: doc } = editor;
    const found = templates(doc, editor);
    if (!found) {
      await commands.executeCommand("editor.action.commentLine");
      return;
    }

    // Two cursors can be in the same tag.
    const edits = new Map<string, { range: Range; text: string }>();
    for (const { first, text, from, last } of found) {
      const rows = text.split("\n");
      const offset = (line: number) =>
        rows
          .slice(0, line - first)
          .reduce((sum, row) => sum + row.length + 1, 0);
      const position = (at: number) => {
        const above = text.slice(0, at).split("\n").length - 1;
        return new Position(first + above, column(text, at));
      };
      for (const edit of toggleComment(text, offset(from), offset(last))) {
        const start = position(edit.start);
        edits.set(start.line + ":" + start.character, {
          range: new Range(start, position(edit.end)),
          text: edit.text,
        });
      }
    }
    await editor.edit((builder) => {
      for (const { range, text } of edits.values())
        builder.replace(range, text);
    });
  }

  void update();
  return Disposable.from(
    commands.registerCommand("spook.toggleTemplateComment", toggle),
    window.onDidChangeActiveTextEditor(() => void update()),
    window.onDidChangeTextEditorSelection(({ textEditor }) => {
      if (textEditor === window.activeTextEditor) void update();
    }),
  );
}
