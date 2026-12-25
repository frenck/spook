import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { ExtensionContext, Uri } from "vscode";

import type { Remote } from "../../../src/connection/session.ts";
import { Draft } from "../../../src/editor/drafts/draft.ts";

const stub =
  "data:text/javascript," +
  encodeURIComponent(`
  export const workspace={}, window={}, QuickPickItemKind={}, ProgressLocation={};
  export class Uri {}
  export class Selection {}
  export class WorkspaceEdit {}
  export const commands={registerCommand(id,fn){this[id]=fn;return {dispose(){}};}};
  export class EventEmitter {
    event=listener=>{this.listener=listener;};
    fire(uri){this.listener?.(uri);}
    dispose(){this.listener=undefined;}
  }
  export class ThemeIcon {constructor(id){this.id=id}}
  export function registerTraceViewer(){return recording=>window.shown.push(recording.run.id);}
`);
const hooks = registerHooks({
  resolve(name, ctx, next) {
    return name === "vscode" || name.endsWith("/trace-viewer.ts")
      ? { url: stub, shortCircuit: true }
      : next(name, ctx);
  },
});
const { registerRunTimeline } =
  await import("../../../src/editor/runs/timeline.ts");
const { registerHistory } =
  await import("../../../src/editor/runs/run-history.ts");
hooks.deregister();
const { workspace, commands, window } = await import(stub);
const uri = { scheme: "spook" } as Uri;
const key = "original";
const home = "https://example.test";

function setup(domain: "automation" | "script" | "dashboard" = "script") {
  const context = { subscriptions: [] } as unknown as ExtensionContext;
  const draft = () =>
    new Draft(
      home,
      { id: domain + ".renamed", kind: domain },
      { key, snapshot: { text: "", revision: "saved" } },
    );
  const calls: unknown[] = [];
  const row = {
    domain,
    item_id: key,
    run_id: "run",
    timestamp: { start: "2026-04-04T11:00:00Z" },
    trigger: "private data",
    error: "private failure",
  };
  const state = {
    draft: draft(),
    afterRead: () => {},
    afterUri: () => {},
    canceled: false,
    changes: 0,
  };
  let remote = {
    home,
    address: home,
    client: {
      result: { capabilities: [] },
      async request(type: string, fields: { run_id?: string }) {
        calls.push([type, fields]);
        state.afterRead();
        if (type === "trace/list")
          return [
            row,
            row,
            { ...row, item_id: "wrong" },
            { ...row, run_id: "second" },
          ];
        return {
          ...row,
          run_id: fields.run_id,
          config: { sequence: [] },
          trace: {},
        };
      },
    },
  } as unknown as Remote;
  window.shown = [];
  const current = () => remote;
  const api = registerHistory(
    context,
    current,
    async () => assert.fail("Unexpected reopen"),
    async () => {
      state.afterUri();
      return uri;
    },
    () => undefined,
    { saved: async () => undefined } as unknown as Parameters<
      typeof registerHistory
    >[5],
  );
  workspace.registerTimelineProvider = (
    id: string,
    label: string,
    scheme: string,
    provider: unknown,
  ) => {
    assert.equal(scheme, "spook");
    assert.ok(id && label);
    workspace.provider = provider;
    return { dispose() {} };
  };
  const refresh = registerRunTimeline(
    context,
    current,
    () => state.draft,
    api.open,
  );
  const provider = workspace.provider;
  provider.onDidChangeTimeline(() => state.changes++);
  return {
    state,
    refresh,
    calls,
    draft,
    reconnect() {
      remote = { ...remote };
    },
    dispose() {
      context.subscriptions.forEach((entry) => entry.dispose());
    },
    list(cursor?: string, scheme = "spook") {
      return provider.provideTimeline(
        { scheme },
        { cursor, limit: 1 },
        {
          get isCancellationRequested() {
            return state.canceled;
          },
        },
      );
    },
    open(item: { command: { command: string; arguments: unknown[] } }) {
      return commands[item.command.command](...item.command.arguments);
    },
  };
}

test("older hosts never call the proposed Timeline API", () => {
  const context = { subscriptions: [] } as unknown as ExtensionContext;
  for (const old of [
    undefined,
    (_scheme: string, _provider: object) => assert.fail(),
  ]) {
    workspace.registerTimelineProvider = old;
    registerRunTimeline(
      context,
      () => undefined,
      () => undefined,
      async () => {},
    )();
    assert.equal(context.subscriptions.length, 0);
  }
});

test("saved script and automation timelines page summaries and only fetch the selected run", async () => {
  for (const domain of ["script", "automation"] as const) {
    const h = setup(domain);
    const first = await h.list();
    assert.equal(first.items.length, 1);
    assert.ok(first.cursor);
    assert.equal(first.items[0].label, "Failed");
    assert.doesNotMatch(JSON.stringify(first), /private/);
    const second = await h.list(first.cursor);
    assert.notEqual(first.items[0].id, second.items[0].id);
    assert.equal(second.cursor, undefined);
    assert.deepEqual(
      h.calls,
      Array(2).fill(["trace/list", { domain, item_id: key }]),
    );
    await h.open(second.items[0]);
    assert.deepEqual(h.calls.at(-1), [
      "trace/get",
      { domain, item_id: key, run_id: "second" },
    ]);
    assert.deepEqual(window.shown, ["second"]);
    h.dispose();
  }
});

test("unrelated files, new drafts, unavailable documents and canceled requests never fetch summaries", async () => {
  const dashboard = setup("dashboard");
  assert.equal(await dashboard.list(), undefined);
  assert.deepEqual(dashboard.calls, []);
  const h = setup();
  assert.equal(await h.list(undefined, "file"), undefined);
  h.state.canceled = true;
  assert.equal(await h.list(), undefined);
  h.state.canceled = false;
  h.state.draft.accessIssue = "replaced";
  assert.equal(await h.list(), undefined);
  h.state.draft = new Draft(home, h.state.draft.ref, {
    key: "new:1",
    snapshot: { text: "", revision: "" },
  });
  assert.equal(await h.list(), undefined);
  assert.deepEqual(h.calls, []);
});

test("ignore stale list replies, command handles and trace reads after lifecycle changes", async () => {
  const h = setup();
  h.state.afterRead = () => (h.state.canceled = true);
  assert.equal(await h.list(), undefined);
  h.state.canceled = false;
  h.state.afterRead = h.reconnect;
  assert.equal(await h.list(), undefined);
  h.state.afterRead = () => {};
  const selected = async () => (await h.list()).items[0];
  const changed = await selected();
  h.state.draft = h.draft();
  await h.open(changed);
  const stale = await selected();
  h.refresh();
  assert.equal(h.state.changes, 1);
  await h.open(stale);
  h.state.afterUri = () => {
    h.state.draft = h.draft();
  };
  await h.open(await selected());
  assert.ok(
    h.calls.every((row) => Array.isArray(row) && row[0] === "trace/list"),
  );
  h.state.afterUri = () => {};
  const pending = await selected();
  h.state.afterRead = () => {
    h.state.draft = h.draft();
  };
  await h.open(pending);
  assert.deepEqual(h.calls.at(-1), [
    "trace/get",
    { domain: "script", item_id: key, run_id: "run" },
  ]);
  assert.deepEqual(window.shown, []);
  h.dispose();
  assert.equal(await h.list(), undefined);
});
