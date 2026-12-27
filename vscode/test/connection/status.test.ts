import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";

import type { ExtensionContext, QuickPickItem } from "vscode";

import { studioHome } from "../../src/connection/home.ts";
import { knowSavedHomes } from "../../src/connection/home-name.ts";
import type { Remote } from "../../src/connection/session.ts";
import type { DocumentChoice } from "../../src/editor/workspace/document-picker.ts";
import { type Fake, fakeModule, fakeVscode } from "../fake-vscode.ts";
import { fakeRemote } from "../home.ts";
import { fakeStatusBarItem } from "../status-bar-item.ts";
import { detailsHost } from "./details/panel.ts";

// Exercise the real status command, connection menu, details and report.
// Leave sign-in, document providers and actual browser launches outside this test.
const { window, commands } = fakeVscode({
  version: "1.130.0",
  window: {
    createOutputChannel: () => ({ info() {}, warn() {}, dispose() {} }),
  },
  Uri: { joinPath() {} },
});

// What the stand-ins below give, and what they were told.
const session: any = {};
const nothing = () => {};
const standIns = {
  accountGuard(_, { hasDrafts }) {
    session.hasDrafts = hasDrafts;
  },
  connectionController: (_context, _host, _folder, display) => ({
    session,
    isOnIt: () => session.selecting && !session.waits,
    async select(home, options) {
      session.selected.push(home);
      session.again = options?.again;
      session.selecting = true;
      await setImmediate();
      session.selecting = false;
      return session.picked ?? session.current;
    },
    offer: (remote) => session.offers.push(remote.home),
    start() {
      session.display = display;
      display(session.current);
    },
    tryAgain: () => session.tries++,
  }),
  documentChoices: (_, kind) => ({
    items: session.items.filter(
      (item: DocumentChoice) => !kind || item.documentKind === kind,
    ),
    missing: [],
  }),
  firstMcpSetup: () => nothing,
  memoryVersions: nothing,
  newCommand: nothing,
  noneFound: (...said) => ["none", ...said].join(" "),
  openConfigurationFolder: (_, remote) => session.opened.push(remote.home),
  firstFolder: () => ({
    async open(remote) {
      session.folders.push(remote.home);
      return session.startsOver;
    },
    async goOn() {
      await Promise.resolve();
      return session.unfinished;
    },
  }),
  openHome: nothing,
  openHomeTab: (remote) => session.tabs.push(remote.home),
  recentDocuments: () => ({ list: () => [], pins: () => [] }),
  registerDocuments(_, { home }) {
    session.choose = home.choose;
    return {
      updateLiveHome: (...now) => session.live.push(now),
      hasDrafts: async () => false,
    };
  },
  registerMcp: () => ({ update: nothing }),
  sameLabel: (root, name) => root.authority === name,
  showAgentTools: nothing,
  showAssistance: nothing,
  showMcpStatus: nothing,
  sidebarWelcome: () => ({}),
  studioSaveStatus: nothing,
  takingItsTime: (work) => work,
  versionKeeper: () => ({ dispose() {} }),
  welcomePage: () => ({
    show: nothing,
    update: (...now) => session.welcome.push(now),
  }),
  workspaceHome: () => session.folder,
} satisfies Fake;

// The modules that put the connection on the screen are all real.
const tested = [
  "extension.ts",
  "connection/commands.ts",
  "connection/home-terminal.ts",
  "connection/screen.ts",
];
const real = [
  ...tested,
  "i18n.ts",
  "context-key.ts",
  "manifest.ts",
  "protocol/capabilities.ts",
  "connection/menu.ts",
  "log.ts",
  "pages/ghost.ts",
  "connection/details/commands.ts",
  "connection/details/problem.ts",
  "connection/home.ts",
  "connection/home-name.ts",
  "connection/joined.ts",
  "connection/status-bar.ts",
  "connection/account-question.ts",
  "editor/workspace/choose-document.ts",
  "editor/drafts/api.ts",
];
// The status bar and the choice of a document are real, what they lean on not.
const aroundThose = [
  "../editor/workspace/home-workspace.ts",
  "../drafts/create-editor.ts",
  "../taking-its-time.ts",
  "./document-picker.ts",
];
const source = new URL("../../src/", import.meta.url).href;
fakeModule((name, importer = "") => {
  if (tested.some((path) => importer === source + path))
    return (
      name !== "vscode" &&
      !real.some((path) => new URL(name, importer).href === source + path)
    );
  return (
    /\/(status-bar|choose-document)\.ts$/.test(importer) &&
    aroundThose.includes(name)
  );
}, standIns);
const { register } = await import("../../src/extension.ts");

type Item = QuickPickItem & { command?: string };
function start(home = "https://home.example/", desktop = true, host = {}) {
  session.tabs = [];
  session.opened = [];
  session.folders = [];
  session.offers = [];
  session.startsOver = false;
  session.unfinished = false;
  session.live = [];
  session.welcome = [];
  session.tries = 0;
  session.selected = [];
  session.waits = false;
  session.picked = undefined;
  const requests: string[] = [];
  session.current = fakeRemote({
    home,
    name: "Lake house",
    async request(type: string) {
      requests.push(type);
      if (type === "get_config") return { components: [] };
      if (type === "auth/current_user") return { name: "Lee", is_admin: true };
      assert.fail(type);
    },
    client: {
      homeassistant: "2026.12.1",
      result: { version: "4.0", protocol: 1, capabilities: [] },
    },
  });
  const status = fakeStatusBarItem();
  window.createStatusBarItem = () => status;
  const executed: string[] = [];
  const signedOut: Remote[] = [];
  const explorer: unknown[] = [];
  const contexts = new Map<unknown, unknown>();
  commands.executeCommand = (
    name: string,
    options?: unknown,
    value?: unknown,
  ) => {
    if (name === "spook.home.focus") return explorer.push(options);
    if (name === "setContext") return void contexts.set(options, value);
    executed.push(name);
    return commands[name]?.();
  };
  register(
    {
      subscriptions: [],
      extension: { packageJSON: { version: "2.0" } },
    } as unknown as ExtensionContext,
    {
      desktop,
      savedSignOut: (remote: Remote) => async () => {
        signedOut.push(remote);
      },
      ...host,
    } as unknown as Parameters<typeof register>[1],
  );
  return {
    status,
    requests,
    signedOut,
    executed,
    explorer,
    contexts,
    click: () => commands[status.command](),
  };
}

test("the selected home status opens connection actions and a live, repeatable identity and access report", async () => {
  const { status, click, requests, executed, signedOut } = start();
  assert.ok(status.visible);
  assert.equal(status.text, "$(home) Lake house");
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

test("the menu says where the connection goes, not what the home is known by", async () => {
  const { click } = start("https://made-up.invalid/");
  session.current.address = "http://192.168.1.10:8123/";
  let title = "";
  window.showQuickPick = (_: Item[], options: { title: string }) => {
    ({ title } = options);
  };
  await click();
  assert.equal(title, "Lake house · http://192.168.1.10:8123/");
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
      const label = kind ? kind[0].toUpperCase() + kind.slice(1) : "Item";
      assert.equal(options.title, "Open " + label + " · Lake house");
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

test("the sidebar only opens when asked, not after connecting", async () => {
  const { explorer } = start();
  session.display(undefined);
  session.display(session.current);
  await commands.executeCommand("spook.connect");
  await setImmediate();
  assert.equal(explorer.length, 0);

  await commands.executeCommand("spook.showPanel");
  assert.equal(explorer.length, 1);
});

test("no command gives the connection to another extension", async () => {
  start();
  // Without a home, the menu of the status bar connects.
  session.picked = session.current;
  session.current = undefined;
  session.display(undefined);
  for (const command of ["connect", "connection", "remoteHome"])
    assert.equal(
      await commands.executeCommand("spook." + command),
      undefined,
      command,
    );
  assert.equal(session.tabs.length, 3);
});

test("only explicit Connect opens the home and its folder, once per concurrent selection", async () => {
  start();
  session.display(undefined);
  session.display(session.current);
  session.items = [];
  window.showInformationMessage = () => undefined;
  await session.choose();
  assert.deepEqual(session.tabs, []);
  await Promise.all([
    commands.executeCommand("spook.connect"),
    commands.executeCommand("spook.connect"),
  ]);
  const { home } = session.current;
  assert.deepEqual(session.folders, [home]);
  assert.deepEqual(session.offers, [home]);
  assert.deepEqual(session.tabs, [home]);
  assert.deepEqual(session.opened, []);

  await commands.executeCommand("spook.openConfigurationFolder");
  assert.deepEqual(session.opened, [home]);
});

test("a window that starts over for the folder leaves the rest to the next one", async () => {
  start();
  session.startsOver = true;
  await commands.executeCommand("spook.connect");
  assert.deepEqual([...session.offers, ...session.tabs], []);
});

test("the window of a folder opens its home once, and offers what waited", async (t) => {
  const home = "https://home.example/";
  t.after(() => delete session.folder);
  session.folder = {
    home,
    root: { scheme: "spook-config", authority: "Lake house" },
  };
  for (const unfinished of [true, false]) {
    start(home);
    session.unfinished = unfinished;
    session.display(undefined);
    session.display(session.current);
    await setImmediate();
    assert.deepEqual(session.offers, unfinished ? [home] : []);
    assert.deepEqual(session.tabs, [home]);
  }
});

test("the status bar says how the reconnecting goes, and trying again is one selection away", async () => {
  const { status, contexts, click } = start();
  const { current: remote } = session;
  const context = (name: string) => contexts.get("spook." + name);
  assert.ok(context("connected") && context("hasHome"));

  const { home, name } = remote;
  const since = new Date(2026, 11, 1, 21, 4).getTime();
  session.current = undefined;
  session.display(undefined, { home, name, since, state: "reconnecting" });
  assert.equal(status.text, "$(debug-disconnect) Reconnecting to Lake house");
  assert.match(status.tooltip, /This is how it was at .*9:04/);
  assert.equal(context("connected"), false);
  assert.equal(context("hasHome"), true);
  assert.equal(context("reconnecting"), true);
  assert.equal(context("notAnswering"), false);

  session.display(undefined, { home, name, since, state: "unanswered" });
  assert.equal(
    status.text,
    "$(debug-disconnect) Lake house is not answering. Try Again",
  );
  assert.equal(context("hasHome"), true);
  assert.equal(context("notAnswering"), true);
  await click();
  assert.equal(session.tries, 1);
  session.display(undefined, {
    ...{ home, name, since, state: "unanswered" },
    trying: true,
  });
  assert.match(status.text, /loading~spin.*Reconnecting to Lake house/);

  session.current = { ...remote, starting: true };
  session.display(session.current);
  assert.equal(status.text, "$(home) Lake house is starting");
  session.current.starting = false;
  session.display(session.current);
  assert.equal(status.text, "$(home) Lake house");
  assert.equal(context("notAnswering"), false);
});

test("the status bar says why Spook does not run, and selecting it starts right away", async (t) => {
  const { status, click } = start();
  const other = "https://lake.example/";
  knowSavedHomes([{ home: other, name: "Lake house" }]);
  t.after(() => knowSavedHomes([]));
  window.showQuickPick = () => assert.fail("a menu with one way to go");
  session.current = undefined;
  for (const [home, issue, text, tooltip] of [
    [
      studioHome,
      "missing",
      "Not Installed",
      "Home Assistant does not have Spook yet. Select to install it.",
    ],
    [
      studioHome,
      "unconfigured",
      "Not Set Up",
      "Spook is installed on Home Assistant. Select to set it up.",
    ],
    [
      other,
      "disabled",
      "Disabled",
      "Spook is disabled on Lake house. Select to enable it.",
    ],
  ]) {
    // One address of a home can be all there is, and a name alone finds none.
    const place = { home, only: "http://192.168.1.2:8123/" };
    session.display(undefined, undefined, { place, issue });
    assert.equal(status.text, "$(info) Spook: " + text);
    assert.equal(status.tooltip, tooltip);
    await click();
    assert.deepEqual(session.selected.pop(), place);
  }

  session.display(undefined, undefined, {
    place: { home: other },
    issue: "outdated",
  });
  assert.equal(status.text, "$(debug-disconnect) Spook: Disconnected");
  session.display(undefined);
  assert.equal(status.text, "$(debug-disconnect) Spook: Disconnected");
});

test("starting over while Spook is installed elsewhere is not a second selection", async () => {
  start();
  session.current = undefined;
  window.showInformationMessage = () => undefined;
  const connect = () => commands.executeCommand("spook.connect");
  await Promise.all([connect(), connect()]);
  assert.equal(session.selected.length, 1);

  session.waits = true;
  await Promise.all([connect(), connect()]);
  assert.equal(session.selected.length, 3);
});

test("Welcome is told about every change, in the same words as the rest", () => {
  start();
  const remote = session.current;
  const away = {
    home: remote.home,
    name: remote.name,
    since: 1,
    state: "reconnecting",
  };
  session.display(undefined, away);
  session.display(undefined, { ...away, state: "unanswered" });
  session.display();
  assert.deepEqual(session.welcome, [
    [remote, undefined],
    [undefined, away],
    [undefined, { ...away, state: "unanswered" }],
    [undefined, undefined],
  ]);
});

test("trying again after a failed connection ends like connecting does", async () => {
  const { executed } = start();
  const { home } = session.current;
  await commands.executeCommand("spook.connect");
  assert.deepEqual(session.tabs, [home]);
  await session.again({ home });
  assert.deepEqual(session.tabs, [home, home]);
  assert.deepEqual(executed, ["spook.connect"]);
});

test("a goodbye takes the views away, also while the home is away", () => {
  const { contexts } = start();
  const { home, name } = session.current;
  session.current = undefined;
  session.display(undefined, { home, name, since: 0, state: "stopped" });
  assert.equal(contexts.get("spook.hasHome"), true);
  assert.equal(contexts.get("spook.reconnecting"), false);
  session.display();
  assert.equal(contexts.get("spook.hasHome"), false);
  assert.equal(contexts.get("spook.notAnswering"), false);
  assert.deepEqual(session.live.at(-1), [undefined, undefined]);
});

test("the key for the terminal of the home goes by what is known of it", (t) => {
  const home = "https://home.example/";
  session.folder = { home, root: { authority: "Lake house" } };
  t.after(() => delete session.folder);
  const { contexts } = start(home);
  const { current: remote } = session;
  const none = (...now: unknown[]) => {
    session.current = now[0];
    session.display(...now);
    return contexts.get("spook.noHomeTerminal");
  };

  assert.equal(none({ ...remote, supervisor: true }), false);
  assert.equal(none({ ...remote, supervisor: false }), true);
  // The folder can be of another home than the one that is connected.
  const other = { ...remote, home: "https://lake.example/", supervisor: true };
  assert.equal(none(other), true);

  // Without a connection nobody knows, and the terminal waits for one.
  const away = { home, name: "Lake house", since: 0, state: "reconnecting" };
  assert.equal(none(undefined, away), false);

  // The Supervisor can turn up during the start, on the same connection.
  const starting = { ...remote, supervisor: false, starting: true };
  assert.equal(none(starting), true);
  Object.assign(starting, { supervisor: true, starting: false });
  assert.equal(none(starting), false);
});

test("waiting for the first connection shows no views yet", () => {
  start();
  session.current = undefined;
  const { contexts } = start();
  session.current = undefined;
  session.display();
  session.display(undefined, {
    home: "https://home.example/",
    name: "home.example",
    state: "reconnecting",
  });
  assert.equal(contexts.get("spook.hasHome"), false);
  assert.equal(contexts.get("spook.reconnecting"), true);
});

test("a mounted configuration uses one connected indicator and restores the disconnected action", () => {
  const home = "https://example.test/";
  session.folder = {
    home,
    root: { scheme: "spook-config", authority: "Lake house" },
  };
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

test("another name for the home changes the status, also in a window of its folder", (t) => {
  const home = "https://home.example/";
  t.after(() => {
    delete session.folder;
    knowSavedHomes([]);
  });
  session.folder = {
    home,
    root: { scheme: "spook-config", authority: "Lake house" },
  };
  const { status } = start(home);
  assert.equal(status.visible, false);

  // VS Code keeps the first name of such a window, so ours has to be there.
  knowSavedHomes([{ home, name: "Lake house", chosenName: "Cabin" }]);
  assert.equal(status.text, "$(home) Cabin");
  assert.equal(status.visible, true);

  knowSavedHomes([{ home, name: "Lake house" }]);
  assert.equal(status.text, "$(home) Lake house");
  assert.equal(status.visible, false);

  // A second home with the same name makes the address part of both.
  knowSavedHomes([
    { home, name: "Lake house" },
    { home: "https://second.example/", name: "Lake house" },
  ]);
  assert.equal(status.text, "$(home) Lake house (home.example)");
  assert.equal(status.visible, true);
  session.display(undefined, {
    home,
    since: 1,
    state: "unanswered",
    trying: false,
  });
  assert.match(
    status.text,
    /^\$\(debug-disconnect\) Lake house \(home\.example\) /,
  );
  knowSavedHomes([{ home, name: "Lake house" }]);
  assert.doesNotMatch(status.text, /home\.example/);
});

test("a browser has the place to rename a home in its menu, once it is signed in", async () => {
  const home = "https://home.example/";
  const renamed: string[] = [];
  const saved: { home: string }[] = [];
  const { click } = start(home, false, {
    savedHomes: async () => saved,
    renameHome: async (address: string) => void renamed.push(address),
  });
  const offered: boolean[] = [];
  window.showQuickPick = (items: Item[]) => {
    const item = items.find(({ command }) => command === "spook.renameHome");
    offered.push(!!item);
    return item;
  };
  await click();
  assert.deepEqual([offered, renamed], [[false], []]);
  saved.push({ home });
  await click();
  assert.deepEqual([offered, renamed], [[false, true], [home]]);
});
