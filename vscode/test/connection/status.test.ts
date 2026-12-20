import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type { ExtensionContext, QuickPickItem } from "vscode";
import { studioHome } from "../../src/connection/home.ts";
import type { Remote } from "../../src/connection/session.ts";

// Exercise the real status command, connection menu, details and report.
// Leave sign-in, document providers and actual browser launches outside this test.
const stub =
  "data:text/javascript," +
  encodeURIComponent(`
  export const window={}, commands={}, env={}, StatusBarAlignment={}, QuickPickItemKind={Separator:-1};
  export const session={}, noop=()=>{};
  export function connectionController(context,host,folder,status,display){
    return { session, start:()=>display(session.current) };
  }
  export function registerMcp(){return {update:noop}}
  export function registerDocuments(){return {updateLiveHome:noop}}
  export const accountGuard=noop, registerWebHandoff=noop, registerWebSignIn=noop,
    recentDocuments=noop, showMcpStatus=noop, openHome=noop, pickWebHome=noop,
    registerWebSignOut=noop, documentChoices=noop,newCommand=noop,workspaceHome=noop,
    chooseHomeWorkspace=noop,editorAPI=noop;
`);
const { window, commands, session } = await import(stub);
const hooks = registerHooks({
  resolve(name, ctx, next) {
    if (
      name === "vscode" ||
      (ctx.parentURL?.endsWith("/src/extension.ts") &&
        ![
          "./connection/menu.ts",
          "./connection/details/commands.ts",
          "./connection/home.ts",
        ].includes(name))
    )
      return { url: stub, shortCircuit: true };
    return next(name, ctx);
  },
});
const { register } = await import("../../src/extension.ts");
hooks.deregister();

type Item = QuickPickItem & { command?: string };
function start(home = "https://home.example/", desktop = true) {
  const requests: string[] = [];
  session.current = {
    home,
    name: "Lake house",
    client: {
      homeassistant: "2026.12.1",
      result: { version: "4.0", protocol: 1, capabilities: [] },
      async request(type: string) {
        requests.push(type);
        if (type === "get_config") return { components: [] };
        if (type === "auth/current_user")
          return { name: "Lee", is_admin: true };
        assert.fail(type);
      },
    },
  } as unknown as Remote;
  const status = {
    text: "",
    tooltip: "",
    command: "",
    visible: false,
    show() {
      this.visible = true;
    },
  };
  window.createStatusBarItem = () => status;
  const handlers = new Map<string, () => Promise<void>>();
  const executed: string[] = [];
  commands.registerCommand = (name: string, fn: () => Promise<void>) =>
    handlers.set(name, fn);
  commands.executeCommand = (name: string) => {
    if (name === "setContext") return;
    executed.push(name);
    return handlers.get(name)?.();
  };
  register(
    {
      subscriptions: [],
      extension: { packageJSON: { version: "2.0" } },
    } as unknown as ExtensionContext,
    { desktop } as Parameters<typeof register>[1],
  );
  return {
    status,
    requests,
    executed,
    click: () => handlers.get(status.command)!(),
  };
}

test("the selected home status opens connection actions and a live, repeatable identity and access report", async () => {
  const { status, click, requests, executed } = start();
  assert.ok(status.visible);
  assert.equal(status.text, "$(remote) Lake house");
  assert.equal(status.command, "spook.connection");
  assert.match(
    status.tooltip,
    /Home Assistant 2026\.12\.1 · Spook 4\.0 · Extension 2\.0 · Protocol 1/,
  );
  let reports = 0;
  window.showQuickPick = (items: Item[], options: { title: string }) => {
    const action = (id: string) => {
      const item = items.find((row) => row.command === "spook." + id);
      assert.ok(item, id);
      return item;
    };
    action("openHome");
    action("reconnect");
    action("signOut");
    if (options.title === "Lake house · https://home.example/") {
      assert.deepEqual(requests, []);
      return action("details");
    }
    assert.equal(options.title, "Lake house · Connection Details");
    assert.equal(action("connect").label, "$(account) Lee");
    assert.equal(action("connect").description, "Administrator");
    assert.match(action("testConnection").description!, /^Connected · \d+ ms$/);
    assert.equal(
      items.find((i) => i.label === "Home Assistant")?.description,
      "2026.12.1",
    );
    assert.equal(
      items.find((i) => i.label === "Spook")?.detail,
      "Extension 2.0 · Protocol 1",
    );
    return ++reports === 1 ? action("testConnection") : undefined;
  };
  await click();
  assert.deepEqual(executed, ["spook.details", "spook.testConnection"]);
  assert.deepEqual(requests, [
    "get_config",
    "auth/current_user",
    "get_config",
    "auth/current_user",
  ]);
});

test("Studio hides sign-out and its internal address, while web discards stale status menu choices", async () => {
  const studio = start(studioHome);
  window.showQuickPick = (items: Item[], options: { title: string }) => {
    assert.equal(options.title, "Lake house · Studio Code Server");
    assert.ok(!items.some((i) => i.command === "spook.signOut"));
    assert.ok(items.some((i) => i.command === "spook.disconnect"));
  };
  assert.doesNotMatch(studio.status.tooltip, /studio-code-server\.invalid/);
  await studio.click();
  assert.deepEqual(studio.executed, []);
  const web = start("https://home.example/", false);
  window.showQuickPick = (items: Item[]) => {
    const signOut = items.find((i) => i.command === "spook.signOut");
    assert.ok(signOut);
    session.current = { ...session.current };
    return signOut;
  };
  await web.click();
  assert.deepEqual(web.executed, []);
});
