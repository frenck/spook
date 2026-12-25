import assert from "node:assert/strict";
import test from "node:test";

import type { ExtensionContext, TextEditor } from "vscode";

import type { Recording } from "../../../src/editor/runs/recording.ts";
import { fakeDocument } from "../../document.ts";
import { fakeVscode } from "../../fake-vscode.ts";

const { commands, workspace, languages, window, Range } = fakeVscode({
  languages: {
    registerDefinitionProvider(_, provider) {
      this.provider = provider;
    },
  },
  window: {
    setStatusBarMessage() {},
    showErrorMessage() {},
    showWarningMessage() {},
  },
});

const { registerTraceNavigation } =
  await import("../../../src/editor/runs/trace-navigation.ts");

const text = "sequence:\n  - action: light.turn_on\n";
const path = "sequence/0";

function setup(open = true) {
  const trace = {
    uri: "spook-trace:/run",
    isClosed: false,
    offsetAt: (offset: number) => offset,
  };
  const draft = fakeDocument(text, { uri: "spook:/draft" });
  const editor = { document: trace } as unknown as TextEditor;
  const recording = {
    source: draft.uri,
    domain: "script",
    text,
    ranges: new Map([[path, { start: 0, end: text.length }]]),
  } as unknown as Recording;
  const recordings = new Map([[trace.uri, recording]]);
  const calls: unknown[] = [];
  workspace.textDocuments = open ? [trace, draft] : [trace];
  window.activeTextEditor = editor;
  window.showTextDocument = (doc: unknown, options: { selection: unknown }) =>
    calls.push([doc, options.selection]);
  commands.executeCommand = (...args: unknown[]) => calls.push(args);
  let matches = true;
  const navigate = registerTraceNavigation(
    { subscriptions: [] } as unknown as ExtensionContext,
    recordings,
    async () => {
      calls.push("reopen");
      workspace.textDocuments.push(draft);
      return draft;
    },
    (doc, source) =>
      matches && doc === workspace.textDocuments[1] && source === recording,
  );
  return {
    trace,
    draft,
    calls,
    mismatch() {
      matches = false;
    },
    replace() {
      recordings.set(trace.uri, { ...recording });
    },
    definition: () => languages.provider.provideDefinition(trace, 15),
    navigate: () => navigate(editor, recording, path),
  };
}

test("F12 accepts only matching open drafts", () => {
  const host = setup();
  assert.equal(host.definition().uri, host.draft.uri);
  assert.equal(host.definition().range, text.indexOf("-"));
  host.mismatch();
  assert.equal(host.definition(), undefined);
  assert.deepEqual(host.calls, []);
});

test("explicit navigation never opens or compares an unrelated draft at the same URI", async () => {
  const host = setup();
  host.mismatch();
  await host.navigate();
  host.draft.getText = () => text.replace("turn_on", "turn_off");
  await host.navigate();
  assert.deepEqual(host.calls, []);
});

test("only explicit navigation reopens and selects the matching draft step", async () => {
  const host = setup(false);
  assert.equal(host.definition(), undefined);
  assert.deepEqual(host.calls, []);
  await host.navigate();
  const offset = text.indexOf("-");
  assert.deepEqual(host.calls, [
    "reopen",
    [host.draft, new Range(offset, offset)],
  ]);
});

test("a changed step in the same draft opens the comparison", async () => {
  const host = setup();
  host.draft.getText = () => text.replace("turn_on", "turn_off");
  await host.navigate();
  assert.deepEqual(host.calls, [
    ["vscode.diff", host.trace.uri, host.draft.uri, "Recorded run ↔ Draft"],
  ]);
});

for (const change of [
  "draft identity",
  "trace closed",
  "trace replaced",
  "editor switched",
]) {
  test(`reopening stops on ${change}`, async () => {
    const host = setup(false);
    const pending = host.navigate();
    if (change === "draft identity") host.mismatch();
    if (change === "trace closed") host.trace.isClosed = true;
    if (change === "trace replaced") host.replace();
    if (change === "editor switched") window.activeTextEditor = undefined;
    await pending;
    assert.deepEqual(host.calls, ["reopen"]);
  });
}

test("definition lookups reuse matches until the draft changes", () => {
  const host = setup();
  let reads = 0;
  host.draft.getText = () => {
    reads++;
    return host.draft.version === 1
      ? text
      : text.replace("turn_on", "turn_off");
  };
  assert.ok(host.definition());
  assert.ok(host.definition());
  assert.equal(reads, 1);
  host.draft.version++;
  assert.equal(host.definition(), undefined);
  assert.equal(reads, 2);
});
