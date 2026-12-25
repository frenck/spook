import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { CompletionSource } from "../../../src/editor/completion/source.ts";

const stub =
  "data:text/javascript," +
  encodeURIComponent(`
  export const handlers = new Map(), executed = [], window = {}, l10n = {t: (text) => text};
  export const commands = {
    registerCommand(id, run) {handlers.set(id, run)},
    executeCommand(id) {executed.push(id)},
  };
  export class Range {constructor(start, end) {this.start = start; this.end = end}}
  export class SnippetString {constructor(value) {this.value = value}}
`);
const { handlers, executed, window } = await import(stub);
const hooks = registerHooks({
  resolve: (name, ctx, next) =>
    name === "vscode" ? { url: stub, shortCircuit: true } : next(name, ctx),
});
const { registerRequiredInputs } =
  await import("../../../src/editor/completion/required-editor.ts");
hooks.deregister();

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

const run = () => handlers.get("spook.completeRequiredInputs")();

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
