import {
  commands,
  Position,
  Range,
  TextDocumentChangeReason,
  window,
  workspace,
  type TextDocument,
  type TextDocumentChangeEvent,
  type TextEditorEdit,
} from "vscode";
import {
  commaMove,
  listMove,
  templateMove,
  textMove,
  type Move,
} from "./value.ts";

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
    setting: "startTextOnNewLine",
    typed: /^[|>]$/,
    before: /(?<=: +|^ *(?:- +)+)[|>]$/,
    after: /^\s*$/,
    move: textMove,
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

// Where a text just started, and the sign that went to its | or > since.
type Started = {
  doc: TextDocument;
  header: Position;
  at: Position;
  sign?: string;
};

// Habits from before the text got its own line: Enter, or the minus of |-.
function corrects(event: TextDocumentChangeEvent, started?: Started) {
  const [change] = event.contentChanges;
  if (
    started?.doc !== event.document ||
    event.reason !== undefined ||
    event.contentChanges.length !== 1 ||
    !change.range.isEmpty ||
    !change.range.start.isEqual(started.at)
  )
    return;
  const { text } = change;
  const { header, at, sign } = started;

  if (/^\r?\n[ \t]*$/.test(text)) {
    // The text is on a new line already.
    const spaces = text.length - text.indexOf("\n") - 1;
    const cursor = new Position(at.line + 1, spaces);
    return (edit: TextEditorEdit) => edit.delete(new Range(at, cursor));
  }
  const typed = new Range(at, at.translate(0, 1));
  if (!sign && /^[-+]$/.test(text))
    return (edit: TextEditorEdit) => {
      edit.insert(header, text);
      edit.delete(typed);
    };
  // With a space it was the first item of a list in the text.
  if (sign && text === " ")
    return (edit: TextEditorEdit) => {
      edit.delete(new Range(header, header.translate(0, 1)));
      edit.replace(typed, sign + " ");
    };
}

// Give a template, a text or a list its own line as soon as someone starts typing it
// behind a key.
export function registerNewLines(
  recognized: (doc: TextDocument) => Promise<boolean>,
) {
  let expected: Expected | undefined;
  let started: Started | undefined;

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

    const correction = corrects(event, started);
    const before = started;
    started = undefined;
    if (correction) {
      const options = { undoStopBefore: false, undoStopAfter: false };
      const { text } = event.contentChanges[0];
      if ((await editor.edit(correction, options)) && /^[-+]$/.test(text))
        started = { ...before!, sign: text };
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

      if (rule.move === textMove) {
        const [sign, indent] = move.text.split("\n");
        const { line } = range.start;
        started = {
          doc,
          header: new Position(line, range.start.character + sign.length),
          at: new Position(line + 1, indent.length),
          sign: sign.slice(1) || undefined,
        };
      }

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
