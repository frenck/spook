import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { ExtensionContext } from "vscode";

import type { Remote } from "../../../../src/connection/session.ts";
import { Draft, parseDraft } from "../../../../src/editor/drafts/draft.ts";

const stub =
  "data:text/javascript," +
  encodeURIComponent(`
  const disposable = {dispose(){}};
  export const commands={registerCommand(id,fn){this[id]=fn;return disposable;}};
  export const debug={registerDebugConfigurationProvider(type,provider){this.provider=provider;return disposable;},registerDebugAdapterDescriptorFactory(type,factory){this.factory=factory;return disposable;}};
  export const workspace={
    getConfiguration(){return {get:(key,fallback)=>key==="debug.enabled"?this.enabled??fallback:fallback}},
    onDidChangeConfiguration(fn){this.changed=fn;return disposable;},
    onDidChangeTextDocument(fn){this.edited=fn;return disposable;},
    onDidCloseTextDocument(fn){this.closed=fn;return disposable;}
  };
  export const window={},Uri={};
  export class EventEmitter {fire(){} dispose(){}}
  export class DebugAdapterInlineImplementation {constructor(adapter){this.adapter=adapter;}}
`);
const hooks = registerHooks({
  resolve(name, ctx, next) {
    return name === "vscode"
      ? { url: stub, shortCircuit: true }
      : next(name, ctx);
  },
});
const { registerDebugger } =
  await import("../../../../src/editor/runs/debug/editor.ts");
hooks.deregister();
const { workspace, commands, debug, window } = await import(stub);
const tick = () => new Promise((resolve) => setImmediate(resolve));

function host(
  text = "sequence:\n  - delay: 1\n",
  kind: "automation" | "script" = "script",
  key = "test",
) {
  const home = "https://example.test/";
  const uri = {
    scheme: "spook",
    path: "/test.yaml",
    toString: () => "spook:/test.yaml",
  };
  const doc = {
    uri,
    isDirty: false,
    isClosed: false,
    version: 1,
    getText: () => text,
  };
  const draft = new Draft(
    home,
    { kind, id: kind + ".test" },
    { key, snapshot: { text, base: text, revision: "saved" } },
  );
  const state = {
    reads: 0,
    starts: 0,
    subscribed: 0,
    released: 0,
    approve: true,
    started: true,
    revision: "saved",
    confirm: () => {},
    subscribing: () => {},
  };
  const prompts: string[] = [];
  const warnings: string[] = [];
  const actions: unknown[][] = [];
  commands.executeCommand = async (...args: unknown[]) => {
    actions.push(args);
  };
  const remote = {
    home,
    address: home,
    name: "Test",
    client: {
      result: { capabilities: ["script.open"] },
      async request(type: string) {
        if (type === "trace/debug/breakpoint/list") return [];
        assert.equal(type, "spook/editor/open_script");
        state.reads++;
        return {
          key: "test",
          revision: state.revision,
          ownership: "managed",
          config: parseDraft(text, "script"),
        };
      },
      async subscribe(type: string) {
        assert.equal(type, "trace/debug/breakpoint/subscribe");
        state.subscribed++;
        state.subscribing();
        return () => {
          state.released++;
        };
      },
    },
  } as unknown as Remote;
  workspace.isTrusted = true;
  workspace.enabled = true;
  const cursor = { isEqual: (other: unknown) => other === cursor };
  window.activeTextEditor = { document: doc, selection: { active: cursor } };
  window.showWarningMessage = async (
    message: string,
    options?: string | { modal: boolean; detail: string },
    choice?: string,
  ) => {
    if (typeof options === "string" || !options?.modal) {
      warnings.push(message);
      state.confirm();
      return state.approve ? options : undefined;
    }
    assert.equal(choice, "Attach Debugger");
    assert.doesNotMatch(options.detail, /disposable|test home/i);
    prompts.push(message + " " + options.detail);
    state.confirm();
    if (state.approve) return choice;
  };
  const create = (configuration: object) =>
    debug.factory.createDebugAdapterDescriptor({ configuration });
  debug.startDebugging = async (_: unknown, config: object) => {
    state.starts++;
    await create(config);
    return state.started;
  };
  const context = { subscriptions: [] } as unknown as ExtensionContext;
  let connected = remote;
  const refresh = registerDebugger(
    context,
    () => connected,
    () => draft,
    async () => ({
      ref: { kind: "script", id: "script.renamed" },
      open: async (selected) => {
        if (selected()) actions.push(["open", "script.renamed"]);
      },
    }),
  );
  return {
    state,
    doc,
    prompts,
    warnings,
    actions,
    draft,
    create,
    start: () => commands["spook.attachDebugger"](),
    switchHome() {
      connected = { ...remote };
      refresh();
    },
    dispose() {
      for (const entry of context.subscriptions) entry.dispose();
    },
  };
}

test("debugging requires trust, an enabled debugger, a clean document and modal consent", async () => {
  const h = host();
  workspace.enabled = false;
  await h.start();
  workspace.enabled = undefined;
  workspace.isTrusted = false;
  await h.start();
  workspace.isTrusted = true;
  h.doc.isDirty = true;
  await h.start();
  assert.equal(h.state.reads, 0);
  h.doc.isDirty = false;
  h.state.approve = false;
  await h.start();
  assert.equal(h.state.reads, 1);
  assert.match(h.prompts[0], /Test.*example.test/);
  assert.match(h.prompts[0], /paused runs/i);
  assert.equal(h.state.starts, 0);
  assert.equal(h.state.subscribed, 0);
  h.dispose();
});

test("only the approved attach can consume its nonce once and start without saving", async () => {
  const h = host();
  await assert.rejects(h.create({ request: "attach" }));
  let used: object | undefined;
  debug.startDebugging = async (
    _: unknown,
    config: { type: string; request: string; nonce: string },
    options: { suppressSaveBeforeStart: boolean },
  ) => {
    assert.equal(config.type, "spook");
    assert.equal(config.request, "attach");
    assert.ok(config.nonce);
    assert.equal(options.suppressSaveBeforeStart, true);
    await assert.rejects(h.create({ ...config, request: "launch" }));
    await assert.rejects(h.create({ ...config, nonce: "wrong" }));
    assert.equal(h.state.subscribed, 0);
    used = config;
    const pending = h.create(config);
    await assert.rejects(h.create(config));
    assert.ok((await pending).adapter);
    return true;
  };
  await h.start();
  assert.ok(used);
  await assert.rejects(h.create(used));
  assert.equal(h.state.reads, 2);
  assert.equal(h.state.subscribed, 1);
  await h.start();
  assert.equal(h.prompts.length, 1);
  h.dispose();
  await tick();
  assert.equal(h.state.released, 1);
});

test("edits during confirmation and a changed saved revision both prevent subscribing", async () => {
  const h = host();
  h.state.confirm = () => {
    h.doc.version++;
  };
  await h.start();
  assert.equal(h.state.starts, 0);
  h.state.confirm = () => {
    h.state.revision = "changed";
  };
  await h.start();
  assert.equal(h.state.starts, 1);
  assert.equal(h.state.subscribed, 0);
  h.dispose();
});

test("failed launch, edits, close, opt-out and home replacement each detach once", async () => {
  for (const reason of [
    "failed",
    "edit",
    "closed",
    "disabled",
    "home",
    "dispose",
  ]) {
    const h = host();
    h.state.started = reason !== "failed";
    await h.start();
    assert.equal(h.state.subscribed, 1);
    switch (reason) {
      case "edit":
        h.doc.version++;
        workspace.edited({ document: h.doc });
        break;
      case "closed":
        h.doc.isClosed = true;
        workspace.closed(h.doc);
        break;
      case "disabled":
        workspace.enabled = false;
        workspace.changed();
        break;
      case "home":
        h.switchHome();
        break;
      case "dispose":
        h.dispose();
        break;
    }
    await tick();
    assert.equal(h.state.released, 1, reason);
    h.dispose();
    await tick();
    assert.equal(h.state.released, 1);
  }
});

test("disposal while awaiting a subscription releases the late listener", async () => {
  const h = host();
  h.state.subscribing = h.dispose;
  await h.start();
  await tick();
  assert.equal(h.state.subscribed, 1);
  assert.equal(h.state.released, 1);
});

test("Run and Debug resolves an empty configuration to a single approved attach", async () => {
  const h = host();
  const resolve = (config = {}) =>
    debug.provider.resolveDebugConfiguration(undefined, config);
  assert.equal(await resolve({ noDebug: true }), undefined);
  assert.equal(
    await resolve({ type: "spook", request: "attach", nonce: "fake" }),
    undefined,
  );
  h.state.approve = false;
  assert.equal(await resolve(), undefined);
  h.state.approve = true;
  const config = await resolve();
  assert.equal(h.prompts.length, 2);
  assert.equal(config.type, "spook");
  assert.equal(config.request, "attach");
  assert.equal(h.state.starts, 0);
  assert.equal(h.state.subscribed, 0);
  assert.ok((await h.create(config)).adapter);
  assert.equal(h.state.subscribed, 1);
  await assert.rejects(h.create(config));
  h.dispose();
  await tick();
  assert.equal(h.state.released, 1);
});

test("F5 offers the managed item from Explorer without starting a debug session", async () => {
  const h = host();
  h.doc.uri.scheme = "spook-config";
  const resolve = () => debug.provider.resolveDebugConfiguration(undefined, {});
  assert.equal(await resolve(), undefined);
  assert.match(h.warnings[0], /managed YAML/);
  assert.deepEqual(h.actions, [["open", "script.renamed"]]);
  h.state.confirm = h.switchHome;
  await resolve();
  assert.equal(h.actions.length, 1);
  assert.equal(h.state.subscribed, 0);
  h.dispose();
});

test("debug recovery targets the original draft and never publishes on a stale prompt", async () => {
  const h = host();
  h.doc.isDirty = true;
  await h.start();
  assert.deepEqual(h.actions, [["spook.saveDocument", h.doc.uri]]);
  assert.equal(h.state.reads, 0);
  h.doc.isDirty = false;
  h.draft.text += "# staged";
  h.state.confirm = () => {
    h.doc.version++;
  };
  await h.start();
  assert.match(h.warnings[1], /Save your local edits/);
  assert.equal(h.actions.length, 1);
  assert.equal(h.state.subscribed, 0);
  h.dispose();
});

test("unsupported actions offer recorded runs and disabled trace storage explains the setting", async () => {
  for (const [text, reason] of [
    ["actions:\n  - parallel: [{delay: 1}]\n", /share a line/],
    ["use_blueprint: {path: example.yaml}\n", /Blueprint/],
  ] as const) {
    const h = host(text, "automation");
    await h.start();
    assert.match(h.warnings[0], reason);
    assert.deepEqual(h.actions, [["spook.runHistory", h.doc.uri]]);
    assert.equal(h.state.reads, 0);
    h.dispose();
  }
  const h = host("trace: {stored_traces: 0}\nsequence: [{delay: 1}]\n");
  await h.start();
  assert.match(h.warnings[0], /trace.stored_traces/);
  assert.deepEqual(h.actions, []);
  h.dispose();
});

test("a stale saved revision offers comparison instead of attaching", async () => {
  const h = host();
  h.state.revision = "changed";
  await h.start();
  assert.deepEqual(h.actions, [["spook.compareDocument", h.doc.uri]]);
  assert.equal(h.state.subscribed, 0);
  h.dispose();
});

test("F5 offers to publish new drafts without attempting a subscription", async () => {
  const h = host("sequence: []", "script", "new:sample");
  await debug.provider.resolveDebugConfiguration(undefined, {});
  assert.match(h.warnings[0], /new script/);
  assert.deepEqual(h.actions, [["spook.saveDocument", h.doc.uri]]);
  assert.equal(h.state.reads, 0);
  assert.equal(h.state.subscribed, 0);
  h.dispose();
});
