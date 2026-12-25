import assert from "node:assert/strict";
import test from "node:test";

import { linedDocument } from "../../../document.ts";
import { fakeVscode } from "../../../fake-vscode.ts";

const { CodeActionKind, languages, window } = fakeVscode({
  window: { visibleTextEditors: [] },
  languages: {
    registerCodeActionsProvider: (_, provider) => {
      languages.provider = provider;
    },
  },
});

const { registerRewrites } =
  await import("../../../../src/editor/yaml/rewrite/editor.ts");

type At = { line: number; character: number };
type Action = {
  title: string;
  isPreferred?: boolean;
  edit: { edits: { range: { start: At; end: At }; text: string }[] };
};

function open(text: string, known = true) {
  const doc = linedDocument(text, {
    uri: {},
  });
  registerRewrites(async () => known);
  const actions = async (
    at: At,
    context: object = { triggerKind: 1 },
  ): Promise<Action[] | undefined> =>
    languages.provider.provideCodeActions(
      doc,
      { start: at, end: at },
      context,
      {},
    );
  function apply({ edit }: Action) {
    let result = text;
    for (const { range, text: changed } of [...edit.edits].reverse())
      result =
        result.slice(0, doc.offsetAt(range.start)) +
        changed +
        result.slice(doc.offsetAt(range.end));
    return result;
  }
  return { doc, actions, apply };
}

const titles = (actions?: Action[]) => actions?.map(({ title }) => title);

test("offer the other ways to write the value at the cursor", async () => {
  const { actions, apply } = open('a: 1\nb: "{{ x }}"\nc: [1, 2]\n');
  const text = await actions({ line: 1, character: 5 });
  assert.deepEqual(titles(text), [
    "Convert to a > text block",
    "Convert to a | text block",
  ]);
  assert.equal(apply(text![0]), "a: 1\nb: >-\n  {{ x }}\nc: [1, 2]\n");

  const list = await actions({ line: 2, character: 0 });
  assert.deepEqual(titles(list), ["Convert to separate lines"]);
  assert.equal(apply(list![0]), 'a: 1\nb: "{{ x }}"\nc:\n  - 1\n  - 2\n');
});

test("stay quiet while the cursor moves, and in other YAML", async () => {
  const at = { line: 0, character: 4 };
  const { actions } = open("c: [1, 2]\n");
  assert.deepEqual(await actions(at, { triggerKind: 2 }), []);
  assert.deepEqual(
    await actions(at, { triggerKind: 1, only: CodeActionKind.QuickFix }),
    [],
  );
  assert.equal(await open("c: [1, 2]\n", false).actions(at), undefined);
});

test("a line with a tab gets a fix for the whole file", async () => {
  const { doc, actions, apply } = open("a:\n\tb: 1\n    \nc:\n\td: 1\n");
  const automatic = { triggerKind: 2 };
  assert.deepEqual(await actions({ line: 0, character: 0 }, automatic), []);

  const found = await actions({ line: 1, character: 1 }, automatic);
  assert.deepEqual(titles(found), ["Replace tabs with spaces"]);
  assert.equal(found![0].isPreferred, true);
  assert.equal(found![0].edit.edits.length, 2);
  assert.equal(apply(found![0]), "a:\n  b: 1\n    \nc:\n  d: 1\n");

  // The editor shows a tab as wide as this.
  window.visibleTextEditors = [{ document: doc, options: { tabSize: 4 } }];
  const wide = await actions({ line: 1, character: 1 }, automatic);
  assert.equal(apply(wide![0]), "a:\n    b: 1\n    \nc:\n    d: 1\n");
  window.visibleTextEditors = [];
});
