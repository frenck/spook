import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type { ExtensionContext } from "vscode";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
 export const commands={},window={},workspace={},ViewColumn={Beside:2};
`);
const { commands, window, workspace } = await import(api);
const hooks = registerHooks({
  resolve(name, ctx, next) {
    return name === "vscode"
      ? { url: api, shortCircuit: true }
      : next(name, ctx);
  },
});
const { registerAutomationTimeline } =
  await import("../../src/editor/automation-timeline.ts");
hooks.deregister();

function host() {
  const doc = {
    version: 1,
    uri: { path: "/private.yaml", scheme: "spook" },
    offsetAt: () => 0,
    getText: () => "triggers: [{trigger: state}]\nactions: [{delay: 30}]",
  };
  const draft = { kind: "automation", revision: "1" };
  const noop = { dispose() {} };
  const messages: unknown[] = [];
  let onMessage: (input: unknown) => void;
  let onChange: (input: unknown) => void;
  let onDispose: () => void;
  const panel = {
    disposed: false,
    webview: {
      html: "",
      onDidReceiveMessage(cb: typeof onMessage) {
        onMessage = cb;
        return noop;
      },
      postMessage(msg: unknown) {
        messages.push(msg);
      },
    },
    onDidDispose(cb: typeof onDispose) {
      onDispose = cb;
      return noop;
    },
    onDidChangeViewState() {
      return noop;
    },
    dispose() {
      this.disposed = true;
      onDispose();
    },
  };
  commands.registerCommand = (name: string, cb: () => Promise<void>) => {
    commands[name] = cb;
    return noop;
  };
  workspace.isTrusted = true;
  workspace.onDidChangeTextDocument = (cb: typeof onChange) => {
    onChange = cb;
    return noop;
  };
  workspace.onDidCloseTextDocument = () => noop;
  window.activeTextEditor = {
    document: doc,
    selection: { isEqual: () => true },
  };
  window.createWebviewPanel = () => panel;
  window.showInformationMessage = () => {};
  registerAutomationTimeline(
    { subscriptions: [] } as unknown as ExtensionContext,
    {
      current: () => undefined,
      lookup: () => draft,
      source: () => {
        throw new Error("No configuration reads expected");
      },
    } as unknown as Parameters<typeof registerAutomationTimeline>[1],
  );
  return {
    open: commands["spook.automationTimeline"],
    messages,
    panel,
    doc,
    draft,
    send: (m: unknown) => onMessage(m),
    edit() {
      doc.version++;
      onChange({ document: doc });
    },
  };
}
test("timeline rejects bad messages, changed draft revisions and closed panels", async () => {
  const h = host();
  await h.open();
  assert.match(h.panel.webview.html, /Automation timeline/);
  h.send({ event: "reload", at: -1 });
  h.send({ event: "write" });
  assert.equal(h.messages.length, 0);
  h.send({ event: "restart", at: 10 });
  assert.equal(h.messages.length, 1);
  h.draft.revision = "2";
  h.send({ event: "restart" });
  assert.ok(h.panel.disposed);
  h.send({ event: "restart" });
  assert.equal(h.messages.length, 1);
});
test("editing the source closes a timeline and an untrusted workspace cannot open it", async () => {
  const h = host();
  workspace.isTrusted = false;
  await h.open();
  assert.equal(h.panel.webview.html, "");
  workspace.isTrusted = true;
  await h.open();
  h.edit();
  assert.ok(h.panel.disposed);
});
