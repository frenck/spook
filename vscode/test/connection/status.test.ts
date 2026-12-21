import { detailsHost } from "./details/panel.ts";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type { ExtensionContext, QuickPickItem } from "vscode";
import { studioHome } from "../../src/connection/home.ts";
import type { DocumentChoice } from "../../src/editor/workspace/document-picker.ts";
import type { Remote } from "../../src/connection/session.ts";

// Exercise the real status command, connection menu, details and report.
// Leave sign-in, document providers and actual browser launches outside this test.
const stub =
  "data:text/javascript," +
  encodeURIComponent(`
  export const firstMcpSetup=()=>()=>{},showAgentTools=()=>{};
  export const window={}, workspace={}, commands={}, env={}, StatusBarAlignment={}, QuickPickItemKind={Separator:-1};
  export const session={}, noop=()=>{};
  export function connectionController(context,host,folder,status,display){
    return { session, select:async()=>session.current, start:()=>{session.display=display;display(session.current)} };
  }
  export function registerMcp(){return {update:noop}}
  export function registerDocuments(context,api){session.choose=api.choose;return {updateLiveHome:noop,hasDrafts:async()=>false}}
  export function recentDocuments(){return {list:()=>[],pins:()=>[]}}
  export function documentChoices(remote,kind){
    return {items:session.items.filter(item=>!kind||item.documentKind===kind),missing:[]};
  }
  export const sidebarWelcome=()=>({}),welcomePage=noop,accountGuard=(_,hasDrafts)=>{session.hasDrafts=hasDrafts}, registerWebHandoff=noop, registerWebSignIn=noop,
    showAssistance=noop, showMcpStatus=noop, openHome=noop, openHomeTab=remote=>session.tabs.push(remote.home), pickWebHome=noop,
    registerWebSignOut=noop, newCommand=noop,workspaceLabel=name=>name,workspaceHome=()=>session.folder,
    chooseHomeWorkspace=noop;
  export function enterHomeWorkspace(){session.mounts++;return session.mounting}
`);
const { window, workspace, commands, session } = await import(stub);
const hooks = registerHooks({
  resolve(name, ctx, next) {
    if (
      name === "vscode" ||
      (ctx.parentURL?.endsWith("/src/extension.ts") &&
        ![
          "./i18n.ts",
          "./connection/menu.ts",
          "./connection/details/commands.ts",
          "./connection/home.ts",
          "./editor/drafts/api.ts",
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
  session.tabs = [];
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
    hide() {
      this.visible = false;
    },
    show() {
      this.visible = true;
    },
  };
  window.createStatusBarItem = () => status;
  const handlers = new Map<string, () => Promise<void>>();
  const executed: string[] = [];
  const signedOut: Remote[] = [];
  const explorer: unknown[] = [];
  commands.registerCommand = (name: string, fn: () => Promise<void>) =>
    handlers.set(name, fn);
  commands.executeCommand = (name: string, options?: unknown) => {
    if (name === "spook.home.focus") return explorer.push(options);
    if (name === "setContext") return;
    executed.push(name);
    return handlers.get(name)?.();
  };
  register(
    {
      subscriptions: [],
      extension: { packageJSON: { version: "2.0" } },
    } as unknown as ExtensionContext,
    {
      desktop,
      canRestoreWorkspace: async () => true,
      savedSignOut: (remote: Remote) => async () => {
        signedOut.push(remote);
      },
    } as unknown as Parameters<typeof register>[1],
  );
  return {
    status,
    requests,
    signedOut,
    executed,
    explorer,
    click: () => handlers.get(status.command)!(),
  };
}

test("the selected home status opens connection actions and a live, repeatable identity and access report", async () => {
  const { status, click, requests, executed, signedOut } = start();
  assert.ok(status.visible);
  assert.equal(status.text, "$(remote) Lake house");
  assert.equal(status.command, "spook.connection");
  assert.match(
    status.tooltip,
    /Home Assistant 2026\.12\.1 · Spook 4\.0 · Extension 2\.0 · Protocol 1/,
  );
  const ui = detailsHost(window);
  window.showQuickPick = (items: Item[], options: { title: string }) => {
    assert.equal(options.title, "Lake house · https://home.example/");
    assert.deepEqual(requests, []);
    return items.find((item) => item.command === "spook.details");
  };
  await click();
  assert.match(ui.html(), /Connected · \d+ ms/);
  for (const label of [
    "Lee",
    "Administrator",
    "2026.12.1",
    "Extension</dt><dd>2.0",
    "Protocol</dt><dd>1",
    "openHome",
    "reconnect",
    "signOut",
    "disconnect",
  ])
    assert.ok(ui.html().includes(label), label);
  await ui.send("test");
  assert.equal(ui.created(), 1);
  await ui.send("signOut");
  assert.deepEqual(signedOut, [session.current]);
  assert.deepEqual(executed, ["spook.details"]);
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

test("Open and direct pickers keep save guidance separate from the disappearing placeholder", async () => {
  start();
  const items: DocumentChoice[] = [
    {
      label: "Hall",
      description: "Automation",
      documentKind: "automation",
      id: "automation.hall",
    },
    {
      label: "Hall",
      description: "Script",
      documentKind: "script",
      id: "script.hall",
      file: { key: "original" },
    },
    {
      label: "Hall",
      description: "Dashboard",
      documentKind: "dashboard",
      id: "hall-board",
      generated: true,
    },
  ];
  session.items = items;
  for (const kind of [
    undefined,
    "automation",
    "script",
    "dashboard",
  ] as const) {
    const choices = items.filter((item) => !kind || item.documentKind === kind);
    const selected = choices.at(-1)!;
    window.showQuickPick = (
      rows: DocumentChoice[],
      options: {
        title: string;
        matchOnDescription: boolean;
        matchOnDetail: boolean;
        placeHolder: string;
        prompt: string;
      },
    ) => {
      assert.deepEqual(rows, choices);
      const label = kind ? kind[0].toUpperCase() + kind.slice(1) : "Document";
      assert.equal(
        options.title,
        "Open " + label + " · Lake house (home.example)",
      );
      assert.equal(options.matchOnDescription, true);
      assert.equal(options.matchOnDetail, true);
      assert.match(
        options.placeHolder,
        kind === "dashboard" ? /URL path/ : /entity ID/,
      );
      assert.match(
        options.prompt,
        /Managed drafts stay local.*Save to Home Assistant/,
      );
      assert.match(options.prompt, /Linked YAML saves to the workspace/);
      return selected;
    };
    assert.deepEqual(await session.choose(kind), {
      home: "https://home.example/",
      ref: { kind: selected.documentKind, id: selected.id },
      file: selected.file,
      generated: selected.generated,
    });
  }
});

test("hosts ignoring the prompt still support cancellation and discard stale creation choices", async () => {
  const { executed } = start();
  session.items = [
    { label: "New Script", description: "", documentKind: "script" },
  ];
  window.showQuickPick = () => undefined;
  assert.equal(await session.choose(), undefined);
  window.showQuickPick = (rows: DocumentChoice[]) => {
    session.current = { ...session.current };
    return rows[0];
  };
  assert.equal(await session.choose("script"), undefined);
  assert.deepEqual(executed, []);
});

for (const folders of [undefined, [{ name: "configuration" }]]) {
  test(`Explorer opens Home Assistant once ${folders ? "with" : "without"} local files`, async (t) => {
    workspace.workspaceFolders = folders;
    t.after(() => {
      delete workspace.workspaceFolders;
    });
    const { explorer } = start();
    await Promise.resolve();
    assert.deepEqual(explorer, [{ preserveFocus: true }]);
    session.display(undefined);
    session.display(session.current);
    await Promise.resolve();
    assert.deepEqual(explorer, [{ preserveFocus: true }]);
  });
}

test("a connection that disappeared before Explorer became available leaves the sidebar alone", async () => {
  const { explorer } = start();
  session.current = undefined;
  await Promise.resolve();
  assert.deepEqual(explorer, []);
});

test("only explicit Connect enters the workspace, once per concurrent selection", async () => {
  session.mounts = 0;
  start();
  session.display(undefined);
  session.display(session.current);
  session.items = [];
  window.showInformationMessage = () => undefined;
  await session.choose();
  assert.equal(session.mounts, 0);
  await Promise.all([
    commands.executeCommand("spook.connect"),
    commands.executeCommand("spook.connect"),
  ]);
  assert.equal(session.mounts, 1);
  assert.deepEqual(session.tabs, [session.current.home]);
});

test("the account switch guard includes unsaved files only from the mounted home", async () => {
  const home = "https://example.test/";
  const uri = {
    scheme: "spook-config",
    authority: "home-test",
    path: "/config/a.yaml",
  };
  session.folder = { home, root: { ...uri, path: "/config" } };
  workspace.textDocuments = [{ uri, isDirty: true }];
  try {
    start(home);
    assert.equal(await session.hasDrafts(home), true);
    assert.equal(await session.hasDrafts("https://another.test/"), false);
    workspace.textDocuments = [
      { uri, isDirty: false },
      { uri: { ...uri, authority: "other" }, isDirty: true },
    ];
    assert.equal(await session.hasDrafts(home), false);
  } finally {
    session.folder = undefined;
    workspace.textDocuments = [];
  }
});

test("a mounted configuration uses one connected indicator and restores the disconnected action", () => {
  const home = "https://example.test/";
  session.folder = { home, root: { scheme: "spook-config" } };
  try {
    const { status } = start(home);
    assert.equal(status.visible, false);
    session.display(undefined);
    assert.equal(status.visible, true);
    session.display(session.current);
    assert.equal(status.visible, false);
    assert.equal(start("https://another.test/").status.visible, true);
  } finally {
    session.folder = undefined;
  }
});

test("the browser opens in the destination workspace only and stays closed on reconnect", async (t) => {
  t.after(() => {
    delete session.mounting;
    delete session.folder;
  });
  const home = "https://home.example/";
  start(home);
  session.mounting = true;
  await commands.executeCommand("spook.connect");
  assert.deepEqual(session.tabs, []);
  session.folder = {
    home,
    root: { scheme: "spook-config", authority: "Lake house" },
  };
  start(home);
  session.display(undefined);
  session.display(session.current);
  assert.deepEqual(session.tabs, [home]);
});
