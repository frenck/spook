import assert from "node:assert/strict";
import test from "node:test";

import type { ConfigurationFile } from "../../../../src/editor/configuration/file-providers.ts";
import { linedDocument } from "../../../document.ts";
import { fakeVscode } from "../../../fake-vscode.ts";

const { languages } = fakeVscode({
  languages: {
    registerCodeActionsProvider: (_, provider) => {
      languages.actions = provider;
    },
    registerCompletionItemProvider: (_, provider) => {
      languages.completion = provider;
    },
  },
});

const { registerAnchorEditing } =
  await import("../../../../src/editor/yaml/anchors/editor.ts");
const { registerAliasCompletion } =
  await import("../../../../src/editor/yaml/anchors/completion.ts");

type Action = {
  title: string;
  edit: { edits: { range: { start: At; end: At }; text: string }[] };
};
type At = { offset: number; line: number; character: number };

function open(marked: string, scheme = "file") {
  const at = marked.indexOf("¦");
  const text = marked.replace("¦", "");
  const doc = linedDocument(text, {
    uri: { scheme },
  });
  return { doc, text, cursor: doc.positionAt(at) };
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
    const { range, text: changed } = edit.edits[0];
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
