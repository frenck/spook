import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type { ExtensionContext, Uri } from "vscode";
import type { Recording } from "../../../src/editor/runs/trace-viewer.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const commands={},window={},Uri={from({authority}){return authority}};
  export const workspace={
    registerTextDocumentContentProvider(_,provider){ this.read=provider.provideTextDocumentContent },
    onDidCloseTextDocument(listener){this.close=listener}
  };
`);
const { commands, window, workspace } = await import(api);
const hooks = registerHooks({
  resolve(name, ctx, next) {
    return name === "vscode"
      ? { url: api, shortCircuit: true }
      : next(name, ctx);
  },
});
const { registerRunDiff } =
  await import("../../../src/editor/runs/run-diff.ts");
hooks.deregister();

function recording(start: number, outcome: string): Recording {
  return {
    domain: "script",
    home: "house",
    key: "test",
    id: "script.test",
    source: { path: "/test.yaml" } as Uri,
    text: "sequence: []\n",
    steps: [],
    labels: new Map(),
    ranges: new Map(),
    clock: {},
    story: { endedItself: false, replaced: false, conditions: 1 },
    run: { id: String(start), start, outcome, failed: false },
  };
}

test("open changed outcomes in chronological order and release each closed comparison", async () => {
  const compare = registerRunDiff({
    subscriptions: [],
  } as unknown as ExtensionContext);
  const old = recording(1, "Cancelled");
  const recent = recording(2, "Finished");
  let message = "";
  window.showInformationMessage = (text: string) => {
    message = text;
  };
  await compare(recent, recording(3, "Finished"));
  assert.match(message, /No differences/);
  let opened: string[] = [];
  commands.executeCommand = (command: string, left: string, right: string) => {
    assert.equal(command, "vscode.diff");
    opened = [left, right];
  };
  await compare(recent, old);
  const [left, right] = opened;
  assert.match(workspace.read(left), /^# Cancelled/);
  assert.match(workspace.read(right), /^# Finished/);
  workspace.close({ uri: left });
  assert.equal(workspace.read(left), undefined);
  assert.ok(workspace.read(right));
  workspace.close({ uri: right });
  assert.equal(workspace.read(right), undefined);

  commands.executeCommand = (_: string, left: string, right: string) => {
    opened = [left, right];
    throw new Error("private diagnostic");
  };
  await assert.rejects(compare(old, recent), {
    message: "Could not open the recorded run comparison.",
  });
  for (const uri of opened) assert.equal(workspace.read(uri), undefined);
});
