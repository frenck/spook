import {
  commands,
  Position,
  Range,
  type TextDocument,
  type TextDocumentChangeEvent,
  type TextEditorEdit,
  window,
  workspace,
} from "vscode";

import type { Edit } from "../spans.ts";
import type { Help, OwnChanges } from "../typing/own-changes.ts";
import { typedChange } from "../typing/typed-change.ts";
import { commaMove, listMove, templateMove, textMove } from "./value.ts";

type Rule = {
  // What one key press inserts, brackets VS Code closes by itself included.
  typed: RegExp;
  // The line up to and including the typed character, from the value on.
  before: RegExp;
  after: RegExp;
  move: (text: string, start: number) => Edit | undefined;
  help: Help;
};

const rules: Rule[] = [
  {
    typed: /^(?:\{\}?|%|#)$/,
    before: /\{[{%#]$/,
    after: /^\}*\s*$/,
    move: templateMove,
    help: "template",
  },
  {
    typed: /^[- ]$/,
    before: /(?<=: +)- ?$/,
    after: /^\s*$/,
    move: listMove,
    help: "list",
  },
  {
    typed: /^[|>]$/,
    before: /(?<=: +|^ *(?:- +)+)[|>]$/,
    after: /^\s*$/,
    move: textMove,
    help: "text",
  },
  {
    typed: /^,$/,
    before:
      /(?<=^ *(?:- +)*(?:\w+: +)?)(?:"[^"]*"|'[^']*'|-?\w[\w.-]*(?: [\w.-]+)*),$/,
    after: /^\s*$/,
    move: commaMove,
    help: "comma",
  },
];

// The rule for what was just typed, and where that value starts. Undo has to
// bring the value back to the line of its key, so it has no rule.
function typedValue(event: TextDocumentChangeEvent) {
  const change = typedChange(event);
  if (!change) return;
  const { document: doc } = event;
  const { text, range } = change;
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
type ExpectedSpace = { doc: TextDocument; at: Position };

function repeatsSpace(
  event: TextDocumentChangeEvent,
  expected?: ExpectedSpace,
) {
  const change = typedChange(event);
  return (
    expected?.doc === event.document &&
    change?.text === " " &&
    change.range.isEmpty &&
    change.range.start.isEqual(expected.at)
  );
}

// Where a text just started, and the sign that went to its | or > since.
type StartedText = {
  doc: TextDocument;
  header: Position;
  at: Position;
  sign?: string;
};

// Habits from before the text got its own line: Enter, or the minus of |-.
function corrects(event: TextDocumentChangeEvent, started?: StartedText) {
  const change = typedChange(event);
  if (
    started?.doc !== event.document ||
    !change?.range.isEmpty ||
    !change.range.start.isEqual(started.at)
  )
    return;
  const { text } = change;
  const { header, at, sign } = started;

  if (/^\r?\n[ \t]*$/.test(text)) {
    // The text is on a new line already.
    const spaces = text.length - text.indexOf("\n") - 1;
    const cursor = new Position(at.line + 1, spaces);
    return {
      edit(builder: TextEditorEdit) {
        builder.delete(new Range(at, cursor));
      },
    };
  }
  const typed = new Range(at, at.translate(0, 1));
  if (!sign && /^[-+]$/.test(text))
    return {
      edit(builder: TextEditorEdit) {
        builder.insert(header, text);
        builder.delete(typed);
      },
      signed: { ...started, sign: text },
    };
  // With a space it was the first item of a list in the text.
  if (sign && text === " ")
    return {
      edit(builder: TextEditorEdit) {
        builder.delete(new Range(header, header.translate(0, 1)));
        builder.replace(typed, sign + " ");
      },
    };
}

// Give a template, a text or a list its own line as soon as its first character
// is typed behind a key.
export function registerNewLines(
  recognized: (doc: TextDocument) => Promise<boolean>,
  own: OwnChanges,
) {
  let expected: ExpectedSpace | undefined;
  let started: StartedText | undefined;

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
      await editor.edit((edit) => edit.delete(space));
      return;
    }

    const correction = corrects(event, started);
    started = undefined;
    if (correction) {
      const { edit, signed } = correction;
      if ((await editor.edit(edit)) && signed) started = signed;
      return;
    }

    const value = typedValue(event);
    if (!value) return;
    const { rule, start } = value;
    if (
      !workspace
        .getConfiguration("spook.typing", doc.uri)
        .get("newLines", true) ||
      !(await recognized(doc))
    )
      return;

    // VS Code refuses an edit when more was typed meanwhile, which can take a
    // few keys. Those all come after the start, so its position still holds.
    for (let attempt = 0; attempt < 10; attempt++) {
      if (
        window.activeTextEditor !== editor ||
        editor.selection.active.line !== doc.positionAt(start).line
      )
        return;
      const text = doc.getText();
      const move = rule.move(text, start);
      if (!move || own.undone(doc, move)) return;
      const from = doc.positionAt(move.start);
      const change = { help: rule.help, edits: [move] };
      if (!(await own.apply(editor, [change]))) continue;

      if (rule.move === textMove) {
        const [sign, indent] = move.text.split("\n");
        const { line, character } = from;
        started = {
          doc,
          header: new Position(line, character + sign.length),
          at: new Position(line + 1, indent.length),
          sign: sign.slice(1) || undefined,
        };
      }

      const comma = rule.move === commaMove;
      if (comma) {
        const added = move.text.split("\n");
        const last = added.length - 1;
        expected = {
          doc,
          at: new Position(from.line + last, added[last].length),
        };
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
