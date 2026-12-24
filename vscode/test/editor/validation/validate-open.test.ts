import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type { Remote } from "../../../src/connection/session.ts";
import type { Draft } from "../../../src/editor/drafts/draft.ts";

const stub =
  "data:text/javascript," +
  encodeURIComponent(`
  export const commands = {registerCommand(name, run) { this[name] = run; }};
  export const window = {}, workspace = {}, ProgressLocation = {};
  export class TabInputText { constructor(uri) { this.uri = uri; } }
  export class TabInputTextDiff {}
`);
const { commands, window, workspace, TabInputText } = await import(stub);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { shortCircuit: true, url: stub }
      : next(name, context);
  },
});
const { registerValidateOpen } =
  await import("../../../src/editor/validation/validate-open.ts");
hooks.deregister();

function fixture() {
  const docs = ["one", "two"].map((home) => ({
    uri: { toString: () => "spook://" + home },
    version: 1,
    draft: { home, ref: { id: "script.hall" } } as Draft,
  }));
  workspace.textDocuments = docs;
  window.tabGroups = {
    all: [{ tabs: docs.map(({ uri }) => ({ input: new TabInputText(uri) })) }],
  };
  const summaries: string[] = [];
  window.setStatusBarMessage = window.showWarningMessage = (message: string) =>
    summaries.push(message);
  window.withProgress = (_options: unknown, task: Function) =>
    task({ report() {} }, { isCancellationRequested: false });
  function connect(home: string) {
    remote = {
      home,
      address: home,
      name: home,
      client: { result: { capabilities: ["editor.validate"] } },
    } as Remote;
  }
  let remote: Remote;
  connect("one");
  const checks: {
    home: string;
    cancelled: () => boolean;
    finish: () => void;
    fail: () => void;
  }[] = [];
  registerValidateOpen(
    () => remote,
    (uri) => docs.find((doc) => doc.uri.toString() === uri.toString())?.draft,
    (_, draft, cancelled) =>
      new Promise((resolve, reject) => {
        checks.push({
          home: draft.home,
          cancelled,
          finish: () => resolve({ count: 0, truncated: false }),
          fail: () => reject(new Error("Unavailable")),
        });
      }),
  );
  return {
    run: () => commands["spook.validateOpen"](),
    checks,
    summaries,
    connect,
  };
}

test("ignore duplicate requests during a batch and allow retry after a failed check", async () => {
  const { run, checks, summaries } = fixture();
  const first = run();
  await run();
  assert.equal(checks.length, 1);
  assert.equal(checks[0].cancelled(), false);
  checks[0].fail();
  await first;
  assert.match(summaries[0], /0 of 1 drafts checked/);
  const retry = run();
  checks[1].finish();
  await retry;
  assert.match(summaries[1], /1 of 1 drafts checked/);
});

test("a rejected progress notification releases the batch guard", async () => {
  const { run, checks } = fixture();
  const progress = window.withProgress;
  window.withProgress = async () => {
    throw new Error("Progress unavailable");
  };
  await assert.rejects(run(), /Progress unavailable/);
  window.withProgress = progress;
  const retry = run();
  checks[0].finish();
  await retry;
});

for (const home of ["one", "two"]) {
  test(`a new connection to ${home} can validate while the old batch finishes`, async () => {
    const { run, checks, summaries, connect } = fixture();
    const first = run();
    connect(home);
    const second = run();
    assert.deepEqual(
      checks.map((check) => check.home),
      ["one", home],
    );
    assert.ok(checks[0].cancelled());
    checks[0].finish();
    await first;
    assert.deepEqual(summaries, []);
    await run();
    assert.equal(checks.length, 2);
    checks[1].finish();
    await second;
    assert.equal(summaries.length, 1);
  });
}
