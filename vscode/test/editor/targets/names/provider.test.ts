import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type { TextDocument } from "vscode";
import { lineEnds } from "../../../../src/editor/live/line-ends.ts";
import type { registerTargetProblems } from "../../../../src/editor/targets/target-problems.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const languages = {}, workspace = {};
  export const Disposable = {from: () => ({dispose() {}})};
  export class EventEmitter {
    listeners = [];
    event = (listener) => {this.listeners.push(listener)};
    fire() {for (const listener of this.listeners) listener()}
  }
  export class InlayHint {
    constructor(position, label) {this.position = position; this.label = label}
  }
`);
const { languages, workspace } = await import(api);
const hooks = registerHooks({
  resolve: (name, context, next) =>
    name === "vscode" ? { url: api, shortCircuit: true } : next(name, context),
});
const { registerTargetNames } =
  await import("../../../../src/editor/targets/names/provider.ts");
hooks.deregister();

type Resolve = ReturnType<typeof registerTargetProblems>["resolve"];

const text = `device_id: abc123
targets: {device_id: abc123, area_id: hall}`;

test("a name gives way to a verdict at the end of its line, and comes back", async () => {
  const doc = {
    uri: {},
    getText: () => text,
    offsetAt: Number,
    positionAt(offset: number) {
      const lines = text.slice(0, offset).split("\n");
      return { line: lines.length - 1, character: lines.at(-1)!.length };
    },
    lineAt: (line: number) => ({ text: text.split("\n")[line] }),
  } as unknown as TextDocument;
  const refs = [...text.matchAll(/abc123/g)].map(({ index }) => ({
    kind: "device",
    id: "abc123",
    start: index,
    end: index + 6,
  }));
  const registry = { lookup: () => ({ name: "Hall lamp" }) };
  workspace.getConfiguration = () => ({ get: () => true });
  workspace.onDidChangeConfiguration = () => {};
  let provider!: {
    onDidChangeInlayHints(listener: () => void): void;
    provideInlayHints(
      ...args: unknown[]
    ): Promise<{ position: { line: number } }[]>;
  };
  languages.registerInlayHintsProvider = (_: unknown, own: typeof provider) => {
    provider = own;
  };

  const ends = lineEnds();
  registerTargetNames(
    (async () => ({
      refs,
      data: { targets: async () => registry },
      current: () => true,
    })) as unknown as Resolve,
    ends,
  );
  let changes = 0;
  provider.onDidChangeInlayHints(() => changes++);
  const lines = async () => {
    const range = { start: 0, end: text.length };
    const hints = await provider.provideInlayHints(doc, range, {});
    return hints.map(({ position }) => position.line);
  };
  assert.deepEqual(await lines(), [0, 1]);

  // The name on the second line stands halfway, so it is in nobody's way.
  ends.claim(doc, "live", [0, 1]);
  assert.equal(changes, 1);
  assert.deepEqual(await lines(), [1]);

  ends.claim(doc, "live", []);
  assert.equal(changes, 2);
  assert.deepEqual(await lines(), [0, 1]);
});
