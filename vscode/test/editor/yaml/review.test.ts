import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { type TestContext } from "node:test";

import type { ExtensionContext, TextEditor, Uri } from "vscode";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  // The review that stays open.
  export const commands = {}, window = {}, workspace = {onDidCloseTextDocument() {return {dispose(){}}}};
  export const ViewColumn = {Beside: -2};
  export class Range {constructor(startLine, startCharacter, endLine, endCharacter){this.start={line:startLine,character:startCharacter};this.end={line:endLine,character:endCharacter}}}
  export class EventEmitter {fire() {} dispose() {}}
  export class TabInputTextDiff {constructor(original, modified){this.original=original;this.modified=modified}}
  export const Uri = {from: ({scheme,authority,path})=>({scheme,authority,path,toString:()=>scheme+"://"+authority+path})};
`);
const { commands, window, workspace, Range, TabInputTextDiff } = await import(
  api
);
const hooks = registerHooks({
  resolve(specifier, ctx, next) {
    return specifier === "vscode"
      ? { shortCircuit: true, url: api }
      : next(specifier, ctx);
  },
});
const { registerYamlReview } =
  await import("../../../src/editor/yaml/review.ts");
hooks.deregister();

function host(t: TestContext) {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const doc = { getText: () => "mode: single", version: 1, isClosed: false };
  const editor = { document: doc, viewColumn: 1 } as unknown as TextEditor;
  window.activeTextEditor = editor;
  type Tab = { input: { modified: unknown } };
  const other: Tab = { input: new TabInputTextDiff("other", "diff") };
  const tabs = [other];
  const state = { current: true, over: false, shown: 0, options: {} };
  const answers: ((choice?: { title: string }) => void)[] = [];
  let asked = () => {};
  workspace.registerTextDocumentContentProvider = () => ({ dispose() {} });
  const group = { activeTab: other };
  window.tabGroups = {
    all: [{ tabs }],
    activeTabGroup: group,
    async close(items: Tab[]) {
      for (const item of items) tabs.splice(tabs.indexOf(item), 1);
    },
  };
  commands.executeCommand = async (
    _: string,
    left: Uri,
    right: Uri,
    _title: string,
    options: object,
  ) => {
    state.options = options;
    tabs.push({ input: new TabInputTextDiff(left, right) });
    group.activeTab = tabs.at(-1)!;
    window.activeTextEditor = undefined;
  };
  window.showInformationMessage = (
    _: string,
    ...choices: { title: string }[]
  ) =>
    new Promise((resolve) => {
      answers.push((choice) =>
        resolve(choices.find(({ title }) => title === choice?.title)),
      );
      asked();
    });
  window.showTextDocument = async () => {
    state.shown++;
    window.activeTextEditor = editor;
  };
  const review = registerYamlReview(
    { subscriptions: [] } as unknown as ExtensionContext,
    "spook-proposal",
    "failed",
  );
  async function run(next: string) {
    window.activeTextEditor = editor;
    const question = new Promise<void>((resolve) => (asked = resolve));
    const opened: string[] = [];
    const done = review(
      editor,
      "Title",
      next,
      () => state.current,
      "Apply?",
      true,
      {
        over: () => state.over,
        opened: (original, modified) =>
          opened.push(String(original), String(modified)),
      },
    );
    await question;
    return { done, opened };
  }
  const settled = async (done: Promise<boolean>) =>
    Promise.race([
      done.then(() => true),
      new Promise((resolve) => setImmediate(() => resolve(false))),
    ]);
  return { state, answers, tabs, other, group, run, settled, doc };
}

test("a review stays open in another tab, without a home and for older YAML", async (t) => {
  const { state, answers, tabs, other, group, run, settled, doc } = host(t);
  const { done, opened } = await run("mode: queued");
  // The summary is above the first line.
  assert.deepEqual(state.options, {
    viewColumn: -2,
    preview: false,
    selection: new Range(0, 0, 0, 0),
  });
  assert.match(opened.join(" "), /before\.yaml .*after\.yaml$/);

  group.activeTab = other;
  state.current = false;
  doc.version++;
  t.mock.timers.tick(5000);
  assert.equal(await settled(done), false);
  assert.equal(tabs.length, 2);

  // Approving older YAML is for the caller to refuse. Nobody is moved for it.
  answers[0]({ title: "Apply" });
  assert.equal(await done, true);
  assert.equal(state.shown, 0);
  assert.deepEqual(tabs, [other]);
});

test("applying goes to the document, cancelling from elsewhere goes nowhere", async (t) => {
  for (const [title, approved, shown] of [
    ["Apply", true, 1],
    ["Cancel", false, 0],
  ] as const) {
    const { state, answers, other, group, run } = host(t);
    const { done } = await run("mode: queued");
    group.activeTab = other;
    answers[0]({ title });
    assert.equal(await done, approved);
    assert.equal(state.shown, shown);
    t.mock.timers.reset();
  }
});

test("closing its tab or signing out ends a review", async (t) => {
  for (const reason of ["tab", "over"]) {
    const { state, tabs, other, run } = host(t);
    const { done } = await run("mode: queued");
    if (reason === "tab") tabs.pop();
    else state.over = true;
    t.mock.timers.tick(500);
    assert.equal(await done, false, reason);
    assert.deepEqual(tabs, [other]);
    t.mock.timers.reset();
  }
});

test("the next review takes the place of the one that is open", async (t) => {
  const { answers, tabs, other, run } = host(t);
  const first = await run("mode: queued");
  const second = await run("mode: parallel");
  assert.equal(await first.done, false);
  assert.equal(tabs.length, 2);
  answers[1]({ title: "Apply" });
  assert.equal(await second.done, true);
  assert.deepEqual(tabs, [other]);
});
