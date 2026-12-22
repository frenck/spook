import {
  commands,
  Position,
  Range,
  TextDocumentChangeReason,
  window,
  workspace,
  type TextDocument,
  type TextDocumentChangeEvent,
} from "vscode";
import { commaMove, listMove, templateMove, type Move } from "./value.ts";

type Rule = {
  section: string;
  setting: string;
  // What one key press inserts, brackets VS Code closes by itself included.
  typed: RegExp;
  // The line up to and including the typed character, from the value on.
  before: RegExp;
  after: RegExp;
  move: (text: string, start: number) => Move | undefined;
};

const rules: Rule[] = [
  {
    section: "spook.templates",
    setting: "startOnNewLine",
    typed: /^(?:\{\}?|%|#)$/,
    before: /\{[{%#]$/,
    after: /^\}*\s*$/,
    move: templateMove,
  },
  {
    section: "spook.yaml",
    setting: "startListOnNewLine",
    typed: /^[- ]$/,
    before: /(?<=: +)- ?$/,
    after: /^\s*$/,
    move: listMove,
  },
  {
    section: "spook.yaml",
    setting: "startListOnComma",
    typed: /^,$/,
    before:
      /(?<=^ *(?:- +)*(?:\w+: +)?)(?:"[^"]*"|'[^']*'|-?\w[\w.-]*(?: [\w.-]+)*),$/,
    after: /^\s*$/,
    move: commaMove,
  },
];

// The rule for what was just typed, and where that value starts.
function typedValue({
  document: doc,
  contentChanges,
  reason,
}: TextDocumentChangeEvent) {
  // Undo has to bring the value back to the line of its key.
  if (
    reason === TextDocumentChangeReason.Undo ||
    reason === TextDocumentChangeReason.Redo ||
    contentChanges.length !== 1
  )
    return;
  const [{ text, range }] = contentChanges;
  const rule = rules.find(({ typed }) => typed.test(text));
  if (!rule) return;

  const { line, character } = range.start;
  const content = doc.lineAt(line).text;
  const match = rule.before.exec(content.slice(0, character + 1));
  if (!match || !rule.after.test(content.slice(character + 1))) return;
  return { rule, start: doc.offsetAt(range.start) + 1 - match[0].length };
}

// People type a space behind a comma. Once that comma became a new list item,
// the space is there already.
type Expected = { doc: TextDocument; at: Position };

function repeatsSpace(event: TextDocumentChangeEvent, expected?: Expected) {
  const [change] = event.contentChanges;
  return (
    expected?.doc === event.document &&
    event.reason === undefined &&
    event.contentChanges.length === 1 &&
    change.text === " " &&
    change.range.isEmpty &&
    change.range.start.isEqual(expected.at)
  );
}

// Give a template or a list its own line as soon as someone starts typing it
// behind a key.
export function registerNewLines(
  recognized: (doc: TextDocument) => Promise<boolean>,
) {
  let expected: Expected | undefined;

  return workspace.onDidChangeTextDocument(async (event) => {
    const { document: doc } = event;
    const editor = window.activeTextEditor;
    if (
      editor?.document !== doc ||
      editor.selections.length !== 1 ||
      !event.contentChanges.length
    )
      return;

    const repeated = repeatsSpace(event, expected) ? expected : undefined;
    expected = undefined;
    if (repeated) {
      const { at } = repeated;
      const space = new Range(at, at.translate(0, 1));
      await editor.edit((edit) => edit.delete(space), {
        undoStopBefore: false,
        undoStopAfter: false,
      });
      return;
    }

    const value = typedValue(event);
    if (!value) return;
    const { rule, start } = value;
    if (
      !workspace
        .getConfiguration(rule.section, doc.uri)
        .get(rule.setting, true) ||
      !(await recognized(doc))
    )
      return;

    // VS Code refuses an edit when somebody typed on meanwhile, which can take
    // a few keys. Those all come after the start, so its position still holds.
    for (let attempt = 0; attempt < 10; attempt++) {
      if (
        window.activeTextEditor !== editor ||
        editor.selection.active.line !== doc.positionAt(start).line
      )
        return;
      const text = doc.getText();
      const move = rule.move(text, start);
      if (!move) return;
      const range = new Range(
        doc.positionAt(move.start),
        doc.positionAt(move.end),
      );
      if (!(await editor.edit((edit) => edit.replace(range, move.text))))
        continue;

      const comma = rule.move === commaMove;
      if (comma) {
        const added = move.text.split("\n");
        const line = range.start.line + added.length - 1;
        expected = { doc, at: new Position(line, added.at(-1)!.length) };
      }

      // Moving to the next line closed the suggestions for the value. A dash
      // alone has none yet: the space after it opens them.
      if (
        (comma || /^(?:\{\{|- )/.test(text.slice(start, start + 2))) &&
        workspace
          .getConfiguration("editor", doc)
          .get("suggestOnTriggerCharacters", true)
      )
        await commands.executeCommand("editor.action.triggerSuggest");
      return;
    }
  });
}
