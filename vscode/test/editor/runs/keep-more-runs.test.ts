import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { TextDocument } from "vscode";
import { parse } from "yaml";

const stub =
  "data:text/javascript," +
  encodeURIComponent(`
  export const commands={},window={},workspace={};
  export class Selection {constructor(start,end){this.start=start;this.end=end}}
  export class WorkspaceEdit {replace(uri,range,text){this.edit={range,text}}}
`);
const { commands, window, workspace } = await import(stub);
const hooks = registerHooks({
  resolve: (name, context, next) =>
    name === "vscode" ? { url: stub, shortCircuit: true } : next(name, context),
});
const { canKeepMore, keepMoreRuns, storedTraces } =
  await import("../../../src/editor/runs/keep-more-runs.ts");
hooks.deregister();

function changed(text: string, count = 50) {
  const edit = storedTraces(text, "automation", count);
  return edit && text.slice(0, edit.start) + edit.text + text.slice(edit.end);
}

test("the setting lands at its own place, and everything else stays as written", () => {
  for (const [before, after] of [
    [
      "alias: Hall # mine\nactions: []\n",
      "alias: Hall # mine\nactions: []\ntrace:\n  stored_traces: 50\n",
    ],
    ["alias: Hall", "alias: Hall\ntrace:\n  stored_traces: 50\n"],
    [
      "alias: Hall\r\nactions: []\r\n",
      "alias: Hall\r\nactions: []\r\ntrace:\r\n  stored_traces: 50\r\n",
    ],
    [
      "trace:\n  stored_traces: 10 # enough\nactions: []\n",
      "trace:\n  stored_traces: 50 # enough\nactions: []\n",
    ],
    [
      "trace:\n    other: 1\nactions: []\n",
      "trace:\n    stored_traces: 50\n    other: 1\nactions: []\n",
    ],
    [
      "trace: { other: 1 }\nactions: []\n",
      "trace: { stored_traces: 50, other: 1 }\nactions: []\n",
    ],
    ["trace:\nactions: []\n", "trace:\n  stored_traces: 50\nactions: []\n"],
    ["trace: {}\nactions: []\n", "trace:\n  stored_traces: 50\nactions: []\n"],
    [
      "alias: Hall\nuse_blueprint:\n  path: hall.yaml\n",
      "alias: Hall\nuse_blueprint:\n  path: hall.yaml\ntrace:\n  stored_traces: 50\n",
    ],
  ])
    assert.equal(changed(before), after);
});

test("a place that is not sure is left alone", () => {
  for (const text of [
    "x: &a { stored_traces: 5 }\ntrace: *a\n",
    "trace: 5\n",
    "{ alias: Hall }\n",
  ])
    assert.equal(changed(text), undefined);
});

function draft(text: string) {
  const state = { text };
  const offsets = (offset: number) => offset;
  const doc = {
    uri: "spook:hall",
    isClosed: false,
    getText: () => state.text,
    positionAt: offsets,
  } as unknown as TextDocument;
  const run: unknown[] = [];
  const editor = { selection: undefined as unknown };
  window.showTextDocument = async () => editor;
  workspace.applyEdit = async ({ edit }: any) => {
    const { start, end } = edit.range;
    state.text = state.text.slice(0, start) + edit.text + state.text.slice(end);
    return true;
  };
  commands.executeCommand = async (...args: unknown[]) => run.push(args);
  return { state, doc, run, editor };
}

const target = { domain: "automation", id: "automation.hall" } as const;

test("somebody picks a number, sees the change, and saves it themselves", async () => {
  const h = draft("alias: Hall\n");
  const offered: string[] = [];
  window.showQuickPick = async (items: any[], options: any) => {
    offered.push(...items.map(({ label }) => label), options.placeHolder);
    assert.match(items[0].detail, /^Suggested\./);
    return items[0];
  };
  await keepMoreRuns(
    { ...target, keeps: 20 },
    async () => h.doc,
    () => ({}) as never,
  );
  // Never fewer than there are now.
  assert.deepEqual(offered.slice(0, 2), ["50 runs", "100 runs"]);
  assert.match(offered[2], /gone do not come back.*memory/);
  assert.deepEqual(parse(h.state.text), {
    alias: "Hall",
    trace: { stored_traces: 50 },
  });
  assert.deepEqual(h.run, [["spook.compareDocument", "spook:hall"]]);
});

test("what somebody types while the draft opens stays as they typed it", async () => {
  const h = draft("alias: Hall\ntrace:\n  stored_traces: 5\nactions: []\n");
  window.showQuickPick = async (items: any[]) => items[0];
  window.showTextDocument = async () => {
    h.state.text = "alias: The whole hall\n" + h.state.text.slice(12);
    return h.editor;
  };
  await keepMoreRuns(
    { ...target, keeps: 5 },
    async () => h.doc,
    () => ({}) as never,
  );
  assert.equal(
    h.state.text,
    "alias: The whole hall\ntrace:\n  stored_traces: 20\nactions: []\n",
  );
});

test("closing the picker opens nothing", async () => {
  window.showQuickPick = async () => undefined;
  await keepMoreRuns(
    { ...target, keeps: 5 },
    () => assert.fail("opened"),
    () => undefined,
  );
});

test("a draft it cannot change says what to write", async () => {
  const h = draft("trace: 5\n");
  window.showQuickPick = async (items: any[]) => items[0];
  await assert.rejects(
    keepMoreRuns(
      { ...target, keeps: 5 },
      async () => h.doc,
      () => ({}) as never,
    ),
    /Set stored_traces to 20 under trace: yourself/,
  );
  assert.equal(h.state.text, "trace: 5\n");
});

test("there is always a next number until the last one", () => {
  assert.equal(canKeepMore(0), true);
  assert.equal(canKeepMore(99), true);
  assert.equal(canKeepMore(100), false);
});
