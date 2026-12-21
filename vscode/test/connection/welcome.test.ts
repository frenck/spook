import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type { ExtensionContext } from "vscode";
import type { ConnectionHost } from "../../src/connection/controller.ts";
import type { Home } from "../../src/connection/home.ts";
const api =
  "data:text/javascript,export const commands={},env={},Uri={joinPath:(a,b)=>a+'/'+b},window={},workspace={isTrusted:true}";
const { window, workspace } = await import(api);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { url: api, shortCircuit: true }
      : next(name, context);
  },
});
const { welcomePage } = await import("../../src/connection/welcome.ts");
hooks.deregister();

test("welcome shortcuts use host-issued choices and stop discovery when hidden", async () => {
  const messages: { id?: string; name?: string }[] = [];
  let receive!: (message: string) => Promise<void>;
  let visibility!: () => void;
  let stopped = 0,
    revealed = 0;
  const panel = {
    visible: true,
    reveal() {
      revealed++;
    },
    onDidDispose() {},
    onDidChangeViewState(fn: typeof visibility) {
      visibility = fn;
    },
    webview: {
      cspSource: "self",
      asWebviewUri: (uri: string) => uri,
      html: "",
      postMessage: (data: (typeof messages)[number]) => messages.push(data),
      onDidReceiveMessage(fn: typeof receive) {
        receive = fn;
      },
    },
  };
  window.createWebviewPanel = () => panel;
  const home = { home: "https://house.example/private-path/", name: "<House>" };
  const nearby = { home: "https://house.local/", name: "Nearby" };
  const selected: (Home | undefined)[] = [];
  const shared = [
    { home: "https://proxy.example/a/" },
    { home: "https://proxy.example/b/" },
  ];
  let scans = 0;
  const show = welcomePage(
    { subscriptions: [], extensionUri: "test" } as unknown as ExtensionContext,
    {
      desktop: true,
      savedHomes: async () => [home, ...shared],
      discoverHomes(found: (home: Home) => void) {
        scans++;
        found(home);
        found(nearby);
        return () => {
          stopped++;
        };
      },
    } as unknown as ConnectionHost,
    async (item) => {
      selected.push(item);
    },
  );
  show();
  show();
  assert.equal(revealed, 1);
  await receive("ready");
  assert.equal(scans, 1);
  assert.deepEqual(
    messages.filter((row) => row.id).map((row) => row.name),
    [home.name, ...shared.map((item) => item.home), nearby.name],
  );
  assert.doesNotMatch(panel.webview.html, /Find nearby homes/);
  visibility();
  assert.equal(scans, 1);
  assert.doesNotMatch(panel.webview.html, /<House>|private-path/);
  assert.doesNotMatch(JSON.stringify(messages), /private-path/);
  await receive("https://other.example/");
  assert.deepEqual(selected, []);
  await receive(messages.find((row) => row.name === home.name)!.id!);
  assert.deepEqual(selected, [home]);
  assert.equal(scans, 1);
  assert.equal(messages.at(-1)?.name, "Nearby");
  const handle = messages.at(-1)!.id!;
  panel.visible = false;
  visibility();
  assert.equal(stopped, 1);
  panel.visible = true;
  visibility();
  await receive("ready");
  assert.equal(scans, 2);
  await receive(handle);
  assert.deepEqual(selected, [home]);
  workspace.isTrusted = false;
  await receive("ready");
  assert.equal(scans, 2);
  assert.deepEqual(messages.at(-1), { reset: true });
});
