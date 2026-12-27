import assert from "node:assert/strict";
import test from "node:test";

import type { CompletionSource } from "../../../src/editor/completion/source.ts";
import { fakeVscode } from "../../fake-vscode.ts";

const executed: any[] = [];
const { commands, window } = fakeVscode({
  commands: {
    executeCommand(id) {
      executed.push(id);
    },
  },
});

const { registerRequiredInputs } =
  await import("../../../src/editor/completion/required-editor.ts");

const text = "views:\n  - cards:\n      - type: tile";
const base = 12;

function open(resolved: () => void = () => {}) {
  const inserted: unknown[][] = [];
  const doc = {
    version: 1,
    offsetAt: (position: number) => position,
    positionAt: (offset: number) => offset,
  };
  const selection = {
    active: base + text.length,
    isEmpty: true,
    isEqual: (other: unknown) => other === selection,
  };
  window.activeTextEditor = {
    document: doc,
    selection,
    selections: [selection],
    async insertSnippet(...args: unknown[]) {
      inserted.push(args);
      return true;
    },
  };
  registerRequiredInputs(async () => {
    resolved();
    return {
      text,
      start: base,
      kind: "dashboard",
      current: () => true,
    } satisfies CompletionSource;
  });
  return { doc, inserted };
}

const run = () => commands["spook.completeRequiredInputs"]();

test("accepting a suggestion inserts its inputs and suggests the first value", async () => {
  const { inserted } = open();
  await run();

  const [[snippet, range, options]] = inserted as [
    [{ value: string }, object, object],
  ];
  const end = base + text.length;
  assert.equal(snippet.value, "\n        entity: $1");
  assert.deepEqual({ ...range }, { start: end, end });
  assert.deepEqual(options, {
    undoStopBefore: true,
    undoStopAfter: true,
    keepWhitespace: true,
  });
  assert.deepEqual(executed.splice(0), ["editor.action.triggerSuggest"]);
});

test("typing on before the inputs arrive leaves the document alone", async () => {
  const { doc, inserted } = open(() => doc.version++);
  await run();

  assert.deepEqual(inserted, []);
  assert.deepEqual(executed, []);
});
