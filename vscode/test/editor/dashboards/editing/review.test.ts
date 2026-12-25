import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { ExtensionContext, TextEditor, Uri } from "vscode";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const commands = {}, window = {}, workspace = {onDidCloseTextDocument() {return {dispose(){}}}};
  export const ViewColumn = {Beside: -2};
  export class Range {}
  export class EventEmitter {fire() {} dispose() {}}
  export class TabInputTextDiff {constructor(original, modified){this.original=original;this.modified=modified}}
  export const Uri = {from: ({scheme,authority,path})=>({scheme,authority,path,toString:()=>scheme+"://"+authority+path})};
`);
const { commands, window, workspace, TabInputTextDiff } = await import(api);
const hooks = registerHooks({
  resolve(specifier, ctx, next) {
    return specifier === "vscode"
      ? { shortCircuit: true, url: api }
      : next(specifier, ctx);
  },
});
const { registerDashboardReview } =
  await import("../../../../src/editor/dashboards/editing/review.ts");
hooks.deregister();

function host() {
  const before = "views: [{title: Private}]";
  const next = "views: [{title: Updated}]";
  const doc = { getText: () => before, version: 3, isClosed: false };
  const editor = { document: doc, viewColumn: 1 } as unknown as TextEditor;
  window.activeTextEditor = editor;
  const unrelated = { input: new TabInputTextDiff("other", "diff") };
  const tabs = [unrelated];
  const state = {
    current: true,
    prompts: 0,
    restored: 0,
    uris: [] as Uri[],
    displayed: [] as string[],
    fail: false,
  };
  let read: (uri: Uri) => string;
  workspace.registerTextDocumentContentProvider = (
    scheme: string,
    provider: { provideTextDocumentContent(uri: Uri): string },
  ) => {
    assert.equal(scheme, "spook-dashboard-review");
    read = provider.provideTextDocumentContent;
    return { dispose() {} };
  };
  window.tabGroups = {
    all: [{ tabs }],
    activeTabGroup: { activeTab: unrelated },
    async close(items: typeof tabs) {
      for (const item of items) tabs.splice(tabs.indexOf(item), 1);
      return true;
    },
  };
  commands.executeCommand = async (
    command: string,
    left: Uri,
    right: Uri,
    title: string,
    options: object,
  ) => {
    assert.equal(command, "vscode.diff");
    assert.equal(title, "Review layout");
    assert.deepEqual(options, { viewColumn: -2, preview: true });
    state.uris = [left, right];
    state.displayed = state.uris.map(read);
    if (state.fail) throw new Error("Cannot open");
    tabs.push({ input: new TabInputTextDiff(left, right) });
    window.tabGroups.activeTabGroup.activeTab = tabs.at(-1);
    window.activeTextEditor = undefined;
  };
  window.showInformationMessage = async (
    _question: string,
    ...choices: { title: string }[]
  ) => {
    state.prompts++;
    assert.deepEqual(
      choices.map((item) => item.title),
      ["Apply", "Cancel"],
    );
    return choices[0];
  };
  window.showWarningMessage = () => {};
  window.showTextDocument = async (document: typeof doc, options: object) => {
    assert.equal(document, doc);
    assert.deepEqual(options, { viewColumn: 1, preview: false });
    state.restored++;
    window.activeTextEditor = editor;
    return editor;
  };
  const subscriptions: { dispose(): void }[] = [];
  const review = registerDashboardReview({ subscriptions } as ExtensionContext);
  const run = () => review(editor, "Review layout", next, () => state.current);
  function clean() {
    assert.deepEqual(tabs, [unrelated]);
    assert.deepEqual(state.uris.map(read), ["", ""]);
  }
  return { state, run, clean, doc, before, next, tabs };
}

test("review local read-only snapshots and restore the draft without editing it", async () => {
  const { run, state, clean, before, next } = host();
  assert.equal(await run(), true);
  assert.deepEqual(state.displayed, [before, next]);
  assert.doesNotMatch(state.uris.join(" "), /Private|Updated|layout/);
  assert.equal(state.restored, 1);
  assert.equal(state.prompts, 1);
  clean();
});

test("cancel, dismissal, stale drafts and a lost connection cannot approve an edit", async () => {
  for (const reason of [
    "cancel",
    "dismiss",
    "changed",
    "closed",
    "home",
    "tab",
    "unrelated",
    "restore",
    "failed",
  ]) {
    const { state, run, doc, clean, tabs } = host();
    state.fail = reason === "failed";
    window.showInformationMessage = async (
      _: string,
      ...choices: unknown[]
    ) => {
      if (reason === "changed") doc.version++;
      if (reason === "closed") doc.isClosed = true;
      if (reason === "home") state.current = false;
      if (reason === "tab") tabs.pop();
      if (reason === "unrelated")
        window.tabGroups.activeTabGroup.activeTab = tabs[0];
      if (reason === "cancel") return choices[1];
      if (reason === "dismiss") return;
      return choices[0];
    };
    const restore = window.showTextDocument;
    if (reason === "restore")
      window.showTextDocument = async (...args: unknown[]) => {
        doc.version++;
        return restore(...args);
      };
    assert.equal(await run(), false, reason);
    if (["tab", "unrelated", "changed", "closed", "home"].includes(reason))
      assert.equal(state.restored, 0, reason);
    clean();
  }
});

test("clear an abandoned review on disconnect even while the prompt is pending", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const { state, run, clean } = host();
  let notify!: () => void;
  const shown = new Promise<void>((resolve) => {
    notify = resolve;
  });
  window.showInformationMessage = () => {
    notify();
    return new Promise(() => {});
  };
  const pending = run();
  await shown;
  assert.equal(await run(), false);
  state.current = false;
  t.mock.timers.tick(1000);
  assert.equal(await pending, false);
  clean();
});

test("identical translated button titles cannot turn Cancel into Apply", async () => {
  const { initializeTranslations } = await import("../../../../src/i18n.ts");
  initializeTranslations("nl", {
    t: (key: string) =>
      key === "Apply" || key === "Cancel" ? "Same title" : key,
  } as Parameters<typeof initializeTranslations>[1]);
  for (const index of [1, 0]) {
    const { run, clean } = host();
    window.showInformationMessage = async (
      _: string,
      ...choices: { title: string }[]
    ) => {
      assert.deepEqual(
        choices.map((c) => c.title),
        ["Same title", "Same title"],
      );
      return choices[index];
    };
    assert.equal(await run(), index === 0);
    clean();
  }
});
