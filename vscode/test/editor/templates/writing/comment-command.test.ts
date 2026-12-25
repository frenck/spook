import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const executed = [], listeners = {}, registered = {};
  export const window = {
    onDidChangeActiveTextEditor(listener) { listeners.editor = listener },
    onDidChangeTextEditorSelection(listener) { listeners.selection = listener },
  };
  export const commands = {
    registerCommand(id, run) { registered[id] = run },
    async executeCommand(...args) { executed.push(args) },
  };
  export class Disposable { static from() {} }
  export class Position {
    constructor(line, character) { this.line = line; this.character = character }
  }
  export class Range {
    constructor(start, end) { this.start = start; this.end = end }
  }
`);
const { window, executed, listeners, registered } = await import(api);
const hooks = registerHooks({
  resolve: (id, context, next) =>
    id === "vscode" ? { url: api, shortCircuit: true } : next(id, context),
});
const { registerTemplateComments } =
  await import("../../../../src/editor/templates/writing/comment-command.ts");
hooks.deregister();

type Position = { line: number; character: number };
type Edit = { range: { start: Position; end: Position }; text: string };

function open(text: string, selections: [Position, Position][]) {
  const state = { text, reads: 0 };
  window.activeTextEditor = {
    document: {
      uri: { path: "/config/a.yaml" },
      version: 1,
      getText() {
        state.reads++;
        return state.text;
      },
    },
    selections: selections.map(([start, end]) => ({ start, end })),
    async edit(change: (builder: object) => void) {
      const edits: Edit[] = [];
      change({
        replace: (range: Edit["range"], value: string) =>
          edits.push({ range, text: value }),
      });
      const lines = state.text.split("\n");
      const at = ({ line, character }: Position) =>
        lines.slice(0, line).join("\n").length + (line ? 1 : 0) + character;
      edits.sort((a, b) => at(b.range.start) - at(a.range.start));
      for (const { range, text: value } of edits)
        state.text =
          state.text.slice(0, at(range.start)) +
          value +
          state.text.slice(at(range.end));
      window.activeTextEditor.document.version++;
    },
  };
  executed.length = 0;
  return state;
}

const cursor = (line: number, character = 3): [Position, Position] => [
  { line, character },
  { line, character },
];
const toggle = () => registered["spook.toggleTemplateComment"]();
const settle = () => new Promise((done) => setImmediate(done));
registerTemplateComments(async () => true);

test("comment the selected lines of a template and take it back", async () => {
  const text = "a:\n  b: >\n    {% if c %}\n    d\n    {% endif %}\n  e: 1";
  // Whole lines: the selection ends at the start of the line after them.
  const state = open(text, [
    [
      { line: 2, character: 0 },
      { line: 4, character: 0 },
    ],
  ]);
  await toggle();
  assert.equal(
    state.text,
    text
      .replace("{% if c %}", "{# {% if c %} #}")
      .replace("    d", "    {# d #}"),
  );
  await toggle();
  assert.equal(state.text, text);
});

test("Windows line endings and two cursors in one tag", async () => {
  const text = "a: >\r\n  {{ b\r\n  | c }}\r\n  d\r\n";
  const state = open(text, [cursor(1), cursor(2)]);
  await toggle();
  assert.equal(state.text, "a: >\r\n  {# {{ b\r\n  | c }} #}\r\n  d\r\n");
});

test("outside a template VS Code writes its own comment", async () => {
  for (const [text, line] of [
    ["a: >\n  {{ b }}\nc: 1", 2],
    ["a: >\n  just text", 1],
  ] as const) {
    const state = open(text, [cursor(line, 1)]);
    await toggle();
    assert.deepEqual(executed, [["editor.action.commentLine"]]);
    assert.equal(state.text, text);
  }
});

test("the key follows the cursor", async () => {
  const state = open("a: >\n  {{ b }}\nc: 1", [cursor(1)]);
  listeners.editor();
  await settle();
  window.activeTextEditor.selections = [cursor(2)].map(([start, end]) => ({
    start,
    end,
  }));
  listeners.selection({ textEditor: window.activeTextEditor });
  await settle();
  assert.deepEqual(executed, [
    ["setContext", "spook.templateBlock", true],
    ["setContext", "spook.templateBlock", false],
  ]);
  // Moving around does not read the text again.
  assert.equal(state.reads, 1);

  // Typing does, and the cursor is in a template now.
  state.text = "a: >\n  {{ b }}\n  c: 1";
  window.activeTextEditor.document.version++;
  listeners.selection({ textEditor: window.activeTextEditor });
  await settle();
  assert.deepEqual(executed.at(-1), [
    "setContext",
    "spook.templateBlock",
    true,
  ]);
});
