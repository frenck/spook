import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { ConfigurationFile } from "../../../../src/editor/configuration/file-providers.ts";

// Offsets are positions here, except where the code needs a line.
const stub =
  "data:text/javascript," +
  encodeURIComponent(`
  export const languages = {
    registerCodeActionsProvider: (_, provider) => {languages.actions = provider},
    registerCompletionItemProvider: (_, provider) => {languages.completion = provider},
  };
  export class Range {constructor(start, end) {this.start = start; this.end = end}}
  export class CodeAction {constructor(title, kind) {this.title = title; this.kind = kind}}
  export class CompletionItem {constructor(label) {this.label = label}}
  export const CompletionItemKind = {};
  const kind = (name) => ({name, intersects: (other) => other.name.startsWith(name)});
  export const CodeActionKind = {
    QuickFix: kind("quickfix"),
    RefactorInline: kind("refactor.inline"),
    RefactorExtract: kind("refactor.extract"),
  };
  export const CodeActionTriggerKind = {Invoke: 1, Automatic: 2};
  export class WorkspaceEdit {
    replace(_, range, text) {this.change = {range, text}}
  }
`);
const { languages } = await import(stub);
const hooks = registerHooks({
  resolve: (name, ctx, next) =>
    name === "vscode" ? { url: stub, shortCircuit: true } : next(name, ctx),
});
const { registerAnchorEditing } =
  await import("../../../../src/editor/yaml/anchors/editor.ts");
const { registerAliasCompletion } =
  await import("../../../../src/editor/yaml/anchors/completion.ts");
hooks.deregister();

type Action = {
  title: string;
  edit: {
    change: { range: { start: At; end: At }; text: string };
  };
};
type At = { offset: number; line: number; character: number };

function open(marked: string, scheme = "file") {
  const at = marked.indexOf("¦");
  const text = marked.replace("¦", "");
  const positionAt = (offset: number): At => {
    const before = text.slice(0, offset).split("\n");
    return {
      offset,
      line: before.length - 1,
      character: before.at(-1)!.length,
    };
  };
  const doc = {
    uri: { scheme },
    version: 1,
    getText: () => text,
    offsetAt: ({ offset }: At) => offset,
    positionAt,
    lineAt: (at: number | At) => ({
      text: text.split("\n")[typeof at === "number" ? at : at.line],
    }),
  };
  return { doc, text, cursor: positionAt(at) };
}

async function actions(marked: string, scheme = "file", triggerKind = 1) {
  const { doc, text, cursor } = open(marked, scheme);
  registerAnchorEditing(async () => true);
  const found: Action[] | undefined =
    await languages.actions.provideCodeActions(
      doc,
      { start: cursor },
      { triggerKind },
      {},
    );
  return (found ?? []).map(({ title, edit }) => {
    const { range, text: changed } = edit.change;
    return [
      title,
      text.slice(0, range.start.offset) +
        changed +
        text.slice(range.end.offset),
    ];
  });
}

test("a draft offers to write everything out, without being asked", async () => {
  assert.deepEqual(await actions("a: &x [1, 2]\nb: *¦x\nc: *x\n", "spook", 2), [
    [
      "Replace all aliases and anchors with their content",
      "a: [1, 2]\nb: [1, 2]\nc: [1, 2]\n",
    ],
    ["Replace *x with its content", "a: &x [1, 2]\nb: [1, 2]\nc: *x\n"],
  ]);
  assert.deepEqual(await actions("a: [1, 2¦]\nb: [1, 2]\n", "spook"), []);
});

test("a file writes out one alias, or shares what is repeated", async () => {
  assert.deepEqual(await actions("a: &x [1, 2]\nb: *¦x\n"), [
    ["Replace *x with its content", "a: &x [1, 2]\nb: [1, 2]\n"],
  ]);
  assert.deepEqual(await actions("a: &x [1, 2]\nb: *¦x\n", "file", 2), []);
  assert.deepEqual(await actions("a: [1, 2¦]\nb: [1, 2]\n"), [
    ["Reuse repeated YAML as *a", "a: &a [1, 2]\nb: *a\n"],
  ]);
});

test("remove an anchor nobody uses, and only that one", async () => {
  assert.deepEqual(await actions("a: &¦x # why\n  b: &y 1\n", "file", 2), [
    ["Remove unused anchor &x", "a: # why\n  b: &y 1\n"],
  ]);
  assert.deepEqual(await actions("a: &¦x\n  b: 1\n", "file", 2), [
    ["Remove unused anchor &x", "a:\n  b: 1\n"],
  ]);
  assert.deepEqual(await actions("a: &¦x 1\nb: *x\n", "file", 2), []);
});

async function completions(marked: string) {
  const { doc, text, cursor } = open(marked);
  registerAliasCompletion({
    doc,
    source: async () => ({ current: () => true }),
  } as unknown as ConfigurationFile);
  const items: { label: string; range: { start: At; end: At } }[] | undefined =
    await languages.completion.provideCompletionItems(doc, cursor, {});
  return (items ?? []).map(({ label, range }) => [
    label,
    text.slice(range.start.offset, range.end.offset),
  ]);
}

test("a merge completes as a whole where a key starts", async () => {
  const base = "a: &x {k: 1}\nv: &v 1\nb:\n  c: 1\n";
  for (const typed of ["", "<", "<<", "<<:", "<<: "])
    assert.deepEqual(
      await completions(base + "  " + typed + "¦\n"),
      [["<<: *x", typed]],
      typed,
    );
  assert.deepEqual(await completions(base + "  <<: *¦\n"), [["x", ""]]);
  // There is a merge already, or this is text.
  assert.deepEqual(await completions(base + "  <<: *x\n  <¦\n"), []);
  assert.deepEqual(await completions(base + "  t: |\n    <¦\n"), []);
});
