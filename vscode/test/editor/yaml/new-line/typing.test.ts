import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

const stub =
  "data:text/javascript," +
  encodeURIComponent(`
  export const executed = [], settings = new Map(), window = {}, listeners = [];
  export class Range {constructor(start, end) {this.start = start; this.end = end}}
  export const TextDocumentChangeReason = {Undo: 1, Redo: 2};
  export const commands = {executeCommand: async (id) => {executed.push(id)}};
  export const workspace = {
    onDidChangeTextDocument: (listener) => listeners.push(listener),
    getConfiguration: (section) => ({
      get: (key, fallback) => settings.get(section + "." + key) ?? fallback,
    }),
  };
`);
const { executed, settings, window, listeners } = await import(stub);
const hooks = registerHooks({
  resolve: (name, ctx, next) =>
    name === "vscode" ? { url: stub, shortCircuit: true } : next(name, ctx),
});
const { registerNewLines } =
  await import("../../../../src/editor/yaml/new-line/typing.ts");
hooks.deregister();

type Position = { line: number; character: number };
type Options = {
  typed?: string;
  reason?: number;
  recognized?: boolean;
  cursors?: number;
  refuse?: (text: string) => string;
};

// The document right after typing, where ¦ marks the last typed character.
async function type(marked: string, options: Options = {}) {
  const { typed = "{}", recognized = true, cursors = 1 } = options;
  const offset = marked.indexOf("¦");
  let text = marked.replaceAll("¦", "");
  let { refuse } = options;
  const positionAt = (at: number): Position => {
    const lines = text.slice(0, at).split("\n");
    return { line: lines.length - 1, character: lines.at(-1)!.length };
  };
  const offsetAt = ({ line, character }: Position) =>
    text
      .split("\n")
      .slice(0, line)
      .reduce((sum, value) => sum + value.length + 1, character);
  const start = positionAt(offset);
  const document = {
    uri: {},
    getText: () => text,
    lineAt: (line: number) => ({ text: text.split("\n")[line] }),
    positionAt,
    offsetAt,
  };
  const selection = { active: start };
  window.activeTextEditor = {
    document,
    selection,
    selections: Array(cursors).fill(selection),
    async edit(change: (edit: object) => void) {
      if (refuse) {
        text = refuse(text);
        refuse = undefined;
        return false;
      }
      change({
        replace({ start, end }: Record<string, Position>, value: string) {
          text =
            text.slice(0, offsetAt(start)) + value + text.slice(offsetAt(end));
        },
      });
      return true;
    },
  };
  listeners.length = 0;
  executed.length = 0;
  registerNewLines(async () => recognized);
  await listeners[0]({
    document,
    reason: options.reason,
    contentChanges: [{ text: typed, range: { start, end: start } }],
  });
  return text;
}

const moved = "a: >\n  {{}}";

test("opening a template moves it and suggests functions again", async () => {
  assert.equal(await type("a: {¦{}}"), moved);
  assert.deepEqual(executed, ["editor.action.triggerSuggest"]);
});

test("it also works without closing brackets, and for blocks", async () => {
  assert.equal(await type("a: {¦{", { typed: "{" }), "a: >\n  {{");
  assert.equal(await type("a: {¦%}", { typed: "%" }), "a: >\n  {%}");
});

test("typing on before the edit lands does not lose the move", async () => {
  const refuse = (text: string) => text.replace("{{}}", "{{ st}}");
  assert.equal(await type("a: {¦{}}", { refuse }), "a: >\n  {{ st}}");
});

test("the setting turns it off", async () => {
  settings.set("spook.templates.startOnNewLine", false);
  try {
    assert.equal(await type("a: {¦{}}"), "a: {{}}");
  } finally {
    settings.clear();
  }
});

test("suggestions stay closed for someone who turned them off", async () => {
  settings.set("editor.suggestOnTriggerCharacters", false);
  try {
    assert.equal(await type("a: {¦{}}"), moved);
    assert.deepEqual(executed, []);
  } finally {
    settings.clear();
  }
});

for (const [name, marked, options] of [
  ["undo", "a: {¦{}}", { reason: 1 }],
  ["redo", "a: {¦{}}", { reason: 2 }],
  ["other files", "a: {¦{}}", { recognized: false }],
  ["several cursors", "a: {¦{}}", { cursors: 2 }],
  ["pasted text", "a: ¦{{ now() }}", { typed: "{{ now() }}" }],
  ["a value behind it", "a: {¦{states('a.b')", { typed: "{" }],
] as [string, string, Options][])
  test("the document stays as it is: " + name, async () => {
    assert.equal(await type(marked, options), marked.replaceAll("¦", ""));
  });

test("a dash behind a list key moves, and leaves suggestions to the space", async () => {
  assert.equal(await type("to: ¦-", { typed: "-" }), "to:\n  -");
  assert.deepEqual(executed, []);
});

test("the space makes a list behind any key, with suggestions", async () => {
  assert.equal(await type("message: ¦-", { typed: "-" }), "message: -");
  assert.equal(await type("message: -¦ ", { typed: " " }), "message:\n  - ");
  assert.deepEqual(executed, ["editor.action.triggerSuggest"]);
});

test("a space typed before the edit lands moves along", async () => {
  const refuse = (text: string) => text + " ";
  assert.equal(await type("to: ¦-", { typed: "-", refuse }), "to:\n  - ");
  assert.deepEqual(executed, ["editor.action.triggerSuggest"]);
});

test("lists and templates have their own setting", async () => {
  settings.set("spook.yaml.startListOnNewLine", false);
  try {
    assert.equal(await type("to: ¦-", { typed: "-" }), "to: -");
    assert.equal(await type("a: {¦{}}"), moved);
  } finally {
    settings.clear();
  }
});
