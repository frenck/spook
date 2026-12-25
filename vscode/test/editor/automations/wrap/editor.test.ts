import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import { parse } from "yaml";

import type { ResolveSource } from "../../../../src/editor/completion/source.ts";

const stub =
  "data:text/javascript," +
  encodeURIComponent(`
  export const commands = {registerCommand: (id, run) => {commands[id] = run}};
  export const window = {};
  export const languages = {
    registerCodeActionsProvider: (_, provider) => {languages.provider = provider},
  };
  export class Range {constructor(start, end) {this.start = start; this.end = end}}
  export class CodeAction {constructor(title, kind) {this.title = title; this.kind = kind}}
  const kind = (name) => ({name, contains: (other) => other.name.startsWith(name)});
  export const CodeActionKind = {
    RefactorRewrite: kind("refactor.rewrite"),
    RefactorExtract: kind("refactor.extract"),
  };
  export const CodeActionTriggerKind = {Invoke: 1, Automatic: 2};
  export const ViewColumn = {Beside: -2};
  export const Disposable = {from: () => ({})};
  export class SnippetString {
    value = "";
    appendText(text) {this.value += text; return this}
    appendTabstop() {this.value += "¦"; return this}
  }
  export class SnippetTextEdit {
    static replace(range, snippet) {return {range, newText: snippet.value}}
  }
  export class WorkspaceEdit {
    edits = [];
    set(_, edits) {this.edits = edits}
    replace(_, range, newText) {this.edits.push({range, newText})}
  }
`);
const { commands, languages, window } = await import(stub);
const hooks = registerHooks({
  resolve: (name, ctx, next) =>
    name === "vscode" ? { url: stub, shortCircuit: true } : next(name, ctx),
});
const { registerStepWrapping } =
  await import("../../../../src/editor/automations/wrap/editor.ts");
hooks.deregister();

const original = `actions:
  - delay: 1
  - delay: 2
  - delay: 3
`;

// Offsets are positions here, which is all the code under test needs.
function open(initial = original) {
  let text = initial;
  const messages: string[] = [];
  const created: string[] = [];
  const state = { current: true };
  const doc = {
    uri: { scheme: "spook" },
    getText: (range?: { start: number; end: number }) =>
      range ? text.slice(range.start, range.end) : text,
    offsetAt: (position: number) => position,
    positionAt: (offset: number) => offset,
  };
  const resolve = (async () => ({
    text,
    start: 0,
    kind: "automation",
    data: { actions: async () => ({ known: new Set(["script.taken"]) }) },
    current: () => state.current,
  })) as unknown as ResolveSource;
  window.activeTextEditor = {
    document: doc,
    async edit(change: (edit: object) => void) {
      change({
        replace(range: { start: number; end: number }, value: string) {
          text = text.slice(0, range.start) + value + text.slice(range.end);
        },
      });
      return true;
    },
  };
  window.showInformationMessage = (message: string) => messages.push(message);
  window.showTextDocument = async () => {};
  window.showInputBox = async () => "Two waits";
  const calledAs: unknown[] = [];
  const openNew = async (
    _home: string,
    _kind: string,
    script: string,
    _label: string,
    _category: undefined,
    id: string,
  ) => {
    created.push(script);
    calledAs.push(id);
    return {};
  };
  registerStepWrapping(
    resolve,
    () => ({ home: "home" }) as never,
    openNew as never,
  );
  return { doc, messages, created, calledAs, state, text: () => text };
}

const lastTwo = { start: original.indexOf("- delay: 2"), end: original.length };

async function actions(
  doc: object,
  range: object,
  context: object = { triggerKind: 1 },
) {
  return languages.provider.provideCodeActions(doc, range, context, {});
}

test("a selection of whole lines offers every block", async () => {
  const { doc } = open();
  const found = await actions(doc, lastTwo);
  assert.deepEqual(
    found.map(({ title }: { title: string }) => title),
    [
      "Wrap in if / then",
      "Wrap in choose",
      "Run in parallel",
      "Move to a new script…",
    ],
  );
  const [edit] = found[0].edit.edits;
  const { start, end } = edit.range;
  assert.equal(
    original.slice(0, start) + edit.newText + original.slice(end),
    `actions:
  - delay: 1
  - if:
      - ¦
    then:
      - delay: 2
      - delay: 3
`,
  );
  assert.equal(await actions(doc, lastTwo, { triggerKind: 2 }), undefined);
});

test("steps move to a script, and a call takes their place", async () => {
  const { doc, created, calledAs, messages, text } = open();
  await commands["spook.moveStepsToScript"](doc, lastTwo);
  assert.deepEqual(parse(created[0]).sequence, [{ delay: 2 }, { delay: 3 }]);
  assert.deepEqual(parse(text()), {
    actions: [{ delay: 1 }, { action: "script.two_waits" }],
  });
  // The draft of the script keeps this, for when its name changes.
  assert.deepEqual(calledAs, ["two_waits"]);
  assert.match(messages[0], /script\.two_waits is a draft too\..*saves both/);
});

test("a name that is taken or a changed draft moves nothing", async () => {
  const { doc, created, state, text } = open();
  window.showInputBox = async ({
    validateInput,
  }: {
    validateInput: (value: string) => string | undefined;
  }) => {
    assert.match(validateInput("Taken")!, /script\.taken exists already/);
    assert.ok(validateInput("玄関"));
    assert.equal(validateInput("Free"), undefined);
    return "Taken";
  };
  await commands["spook.moveStepsToScript"](doc, lastTwo);
  window.showInputBox = async () => {
    state.current = false;
    return "Free";
  };
  await commands["spook.moveStepsToScript"](doc, lastTwo);
  assert.deepEqual(created, []);
  assert.equal(text(), original);
});

test("steps that need their place say why", async () => {
  const stop = "actions:\n  - stop: Done\n";
  const { doc, created, messages, text } = open(stop);
  await commands["spook.moveStepsToScript"](doc, { start: 15, end: 15 });
  assert.match(messages[0], /use stop/);
  assert.deepEqual(created, []);
  assert.equal(text(), stop);
});
