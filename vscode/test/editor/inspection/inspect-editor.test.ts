import assert from "node:assert/strict";
import test from "node:test";

import type { ExtensionContext, TextDocument } from "vscode";

import { studioHome } from "../../../src/connection/home.ts";
import type { Remote } from "../../../src/connection/session.ts";
import { Draft, type EditorAPI } from "../../../src/editor/drafts/draft.ts";
import { useDutch } from "../../dutch.ts";
import { fakeVscode } from "../../fake-vscode.ts";
import { fakeRemote } from "../../home.ts";

const listen = () => ({ dispose() {} });
const { commands, env, window, workspace } = fakeVscode({
  commands: { registerCommand: listen },
  Uri: { parse: String },
  window: {
    tabGroups: { activeTabGroup: {} },
    onDidChangeActiveTextEditor: listen,
    onDidChangeTextEditorSelection: listen,
    onDidChangeVisibleTextEditors: listen,
  },
  workspace: {
    onDidChangeTextDocument: listen,
    onDidCloseTextDocument: listen,
  },
  languages: { registerHoverProvider: listen },
});

const { registerInspection } =
  await import("../../../src/editor/inspection/inspect-editor.ts");

function host(key = "hall") {
  const internal: string[] = [];
  const external: string[] = [];
  const contexts: unknown[] = [];
  const state = {
    stops: 0,
    session: "",
    current: undefined as Remote | undefined,
  };
  const item = {
    key,
    revision: "one",
    config: { actions: [] },
    ownership: "managed" as const,
  };
  const draft = new Draft(
    studioHome,
    { kind: "automation", id: "automation.hall" },
    item,
  );
  const uri = { toString: () => "spook://hall" };
  const doc = { uri, isClosed: false } as TextDocument;
  window.activeTextEditor = { document: doc };
  window.visibleTextEditors = [];
  workspace.getConfiguration = () => ({
    get: () => "https://home.test/prefix/",
  });
  const browser = "workbench.action.browser.open";
  commands.getCommands = async () => [browser];
  commands.executeCommand = async (
    name: string,
    options: { url: string } | string,
    value?: unknown,
  ) => {
    if (options === "spook.inspecting") contexts.push(value);
    if (name !== browser || typeof options === "string") return;
    internal.push(options.url);
    throw new Error("Unsupported browser");
  };
  env.openExternal = async (url: string) => {
    external.push(url);
    return true;
  };
  state.current = fakeRemote({
    home: studioHome,
    capabilities: ["editor.inspect"],
    async subscribe(_: string, fields: { session: string }) {
      state.session = fields.session;
      return () => state.stops++;
    },
  });
  const inspection = registerInspection(
    { subscriptions: [] } as unknown as ExtensionContext,
    { open: async () => item } as unknown as EditorAPI,
    () => state.current,
  );
  return {
    state,
    internal,
    external,
    contexts,
    start: () => inspection.start(doc, draft),
    stop: inspection.stop,
  };
}

test("a failed integrated browser opens the same paired Studio URL externally", async () => {
  const h = host();
  await h.start();
  assert.match(h.state.session, /^[a-f0-9]{32}$/);
  assert.deepEqual(h.external, [
    "https://home.test/prefix/config/automation/edit/hall?spook_inspect=" +
      h.state.session,
  ]);
  assert.deepEqual(h.internal, h.external);
  assert.equal(h.state.stops, 0);
  h.stop();
  assert.equal(h.state.stops, 1);
});

test("the menus know which document is being inspected", async () => {
  const h = host();
  await h.start();
  assert.deepEqual(h.contexts, [false, ["spook://hall"]]);
  h.stop();
  assert.equal(h.contexts.at(-1), false);
});

test("a stopped inspection or changed connection cancels browser fallback", async () => {
  for (const stop of [true, false]) {
    const h = host();
    commands.executeCommand = async (name: string) => {
      if (name !== "workbench.action.browser.open") return;
      if (stop) h.stop();
      else h.state.current = undefined;
      throw new Error("Unavailable");
    };
    await h.start();
    assert.deepEqual(h.external, []);
    assert.equal(h.state.stops, 1);
  }
});

test("successful integrated browser opens no external page and double failure releases the session", async () => {
  const h = host();
  commands.executeCommand = async () => {};
  await h.start();
  assert.deepEqual(h.external, []);
  h.stop();
  const failure = host();
  env.openExternal = async () => false;
  await assert.rejects(failure.start(), /Could not open Home Assistant/);
  assert.equal(failure.state.stops, 1);
});

test("an invalid automation ID is explained in Dutch before opening the browser", async (context) => {
  useDutch(context);
  const h = host("bad/id");
  await assert.rejects(
    h.start(),
    /Kan deze automatiserings-ID niet openen in de browser/,
  );
  assert.deepEqual(h.internal, []);
  assert.deepEqual(h.external, []);
});
