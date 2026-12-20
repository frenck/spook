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
  export const debug={registerDebugAdapterDescriptorFactory(type,factory){this.factory=factory;return disposable;}};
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

function host() {
  const home = "https://example.test/";
  const text = "sequence:\n  - delay: 1\n";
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
    { kind: "script", id: "script.test" },
    { key: "test", snapshot: { text, base: text, revision: "saved" } },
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
  const remote = {
    home,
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
  window.activeTextEditor = { document: doc };
  window.showWarningMessage = async (
    message: string,
    options?: { modal: boolean; detail: string },
    choice?: string,
  ) => {
    if (!options?.modal) return;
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
  );
  return {
    state,
    doc,
    prompts,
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

test("debugging requires trust, explicit opt-in, a clean document and modal consent", async () => {
  const h = host();
  workspace.enabled = undefined;
  await h.start();
  workspace.enabled = true;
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
