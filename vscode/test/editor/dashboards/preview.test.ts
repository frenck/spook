import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { Remote } from "../../../src/connection/session.ts";
import type { HomeData } from "../../../src/editor/home/home-data.ts";
import type { ExtensionContext } from "vscode";

const stub =
  "data:text/javascript," +
  encodeURIComponent(`
 export const commands={registerCommand(id,fn){this.open=fn}};
 export const ViewColumn={Beside:2};
 const disposable={dispose(){}};
 export const window={activeTextEditor:{document:{offsetAt:()=>0},selection:{}},
 createWebviewPanel(){return this.panel}};
 export const workspace={isTrusted:true,onDidChangeTextDocument(fn){this.change=fn;return disposable},onDidCloseTextDocument(fn){this.close=fn;return disposable}};
`);
const { window, workspace, commands } = await import(stub);
const hooks = registerHooks({
  resolve(name, ctx, next) {
    return name === "vscode"
      ? { url: stub, shortCircuit: true }
      : next(name, ctx);
  },
});
const { registerDashboardPreview } =
  await import("../../../src/editor/dashboards/preview.ts");
hooks.deregister();

test("preview follows unsaved edits, scopes the feed to known IDs, and stops on hide and close", async () => {
  const subscriptions: string[][] = [];
  let stops = 0;
  const remote = {
    client: {
      async subscribe(type: string, detail: { entity_ids: string[] }) {
        assert.equal(type, "subscribe_entities");
        subscriptions.push(detail.entity_ids);
        return () => stops++;
      },
    },
  } as unknown as Remote;
  const doc = window.activeTextEditor.document;
  const messages: {
    model?: { title: string };
    values: unknown[];
    error?: string;
  }[] = [];
  const listener = (name: string) => (fn: unknown) => {
    window[name] = fn;
    return { dispose() {} };
  };
  const panel = (window.panel = {
    visible: true,
    dispose() {
      window.disposed();
    },
    onDidChangeViewState: listener("visibility"),
    onDidDispose: listener("disposed"),
    webview: {
      onDidReceiveMessage: listener("receive"),
      postMessage(data: (typeof messages)[number]) {
        messages.push(data);
      },
    },
  });
  let text =
    "title: Draft\nviews: [{cards: [{type: entities, entities: [sensor.lux, light.unknown]}]}, {cards: []}]";
  const data = {
    entities: async () => [{ id: "sensor.lux", state: "12", unit: "lx" }],
  } as unknown as HomeData;
  const clear = registerDashboardPreview(
    { subscriptions: [] } as unknown as ExtensionContext,
    () => remote,
    async () => ({
      text,
      kind: "dashboard",
      start: 0,
      current: () => true,
      data,
    }),
  );
  commands.open();
  window.receive("ready");
  await delay(1);
  assert.deepEqual(subscriptions, [["sensor.lux"]]);
  assert.equal(messages.at(-1)?.values.length, 1);
  text = text.replace("Draft", "Edited");
  workspace.change({ document: doc, contentChanges: [{}] });
  await delay(300);
  assert.equal(messages.filter((m) => m.model).at(-1)?.model?.title, "Edited");
  assert.equal(subscriptions.length, 1);
  window.receive(1);
  await delay(1);
  assert.equal(stops, 1);
  assert.equal(subscriptions.length, 1);
  window.receive(0);
  await delay(1);
  panel.visible = false;
  window.visibility();
  assert.equal(stops, 2);
  panel.visible = true;
  window.visibility();
  await delay(1);
  clear();
  assert.equal(stops, 3);
});
