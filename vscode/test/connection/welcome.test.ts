import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { ExtensionContext, l10n } from "vscode";

import type { Away } from "../../src/connection/away.ts";
import type { ConnectionHost } from "../../src/connection/controller.ts";
import type { Address } from "../../src/connection/home.ts";
import type { Home } from "../../src/connection/home.ts";
import { knowSavedHomes } from "../../src/connection/home-name.ts";
import type { Remote } from "../../src/connection/session.ts";
import { initializeTranslations } from "../../src/i18n.ts";

const api =
  "data:text/javascript,export const commands={},env={},Uri={joinPath:(a,b)=>a+'/'+b},window={},workspace={isTrusted:true}";
const { commands, window, workspace } = await import(api);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { url: api, shortCircuit: true }
      : next(name, context);
  },
});
const { welcomePage } = await import("../../src/connection/welcome.ts");
const { homeContents } = await import("../../src/connection/home-contents.ts");
hooks.deregister();

type Message = Record<string, unknown> & { id?: string; name?: string };

function open(
  host: Partial<ConnectionHost>,
  connect: (home?: Home) => Promise<void> = async () => {},
) {
  const messages: Message[] = [];
  let receive!: (message: string) => Promise<void>;
  let visibility!: () => void;
  let revealed = 0;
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
      postMessage: (data: Message) => messages.push(data),
      onDidReceiveMessage(fn: typeof receive) {
        receive = fn;
      },
    },
  };
  workspace.isTrusted = true;
  window.createWebviewPanel = () => panel;
  const executed: string[] = [];
  commands.executeCommand = async (name: string) => executed.push(name);
  const page = welcomePage(
    { subscriptions: [], extensionUri: "test" } as unknown as ExtensionContext,
    { desktop: true, ...host } as unknown as ConnectionHost,
    connect,
  );
  page.show();
  return {
    ...page,
    panel,
    messages,
    executed,
    revealed: () => revealed,
    say: (message: string) => receive(message),
    look(visible: boolean) {
      panel.visible = visible;
      visibility();
    },
    // What was sent since the last time somebody asked.
    news: () => messages.splice(0),
  };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

test("a home in the list follows its name, and stays the same row", async (t) => {
  t.after(() => knowSavedHomes([]));
  const first = { home: "https://first.example/", name: "Home" };
  const second = { home: "https://second.example/", name: "Home" };
  knowSavedHomes([first, second]);
  const selected: (Home | undefined)[] = [];
  const { say, news, panel } = open(
    { savedHomes: async () => [first, second] },
    async (home) => void selected.push(home),
  );
  await say("ready");
  const [one, other] = news().filter((row) => row.id);
  assert.deepEqual(
    [one.name, one.address, other.name, other.address],
    ["Home", "first.example", "Home", "second.example"],
  );

  knowSavedHomes([first, { ...second, chosenName: "Cabin" }]);
  const changed = news();
  assert.ok(!changed.some((message) => "reset" in message));
  assert.deepEqual(
    changed.filter((row) => row.id).map(({ id, name }) => [id, name]),
    [
      [one.id, "Home"],
      [other.id, "Cabin"],
    ],
  );
  await say(other.id!);
  assert.deepEqual(selected, [second]);

  // Out of sight there is nothing to tell. It asks again when it is back.
  panel.visible = false;
  knowSavedHomes([first, second]);
  assert.deepEqual(news(), []);
});

function connection(
  states: () => Promise<unknown>,
  capabilities = [
    "automation.open",
    "script.open",
    "dashboard.open",
    "editor.folder",
  ],
) {
  const requests: string[] = [];
  return {
    requests,
    remote: {
      home: "https://house.example/",
      address: "https://house.example/",
      name: "My Home",
      client: {
        result: { capabilities },
        request(type: string) {
          requests.push(type);
          if (type === "get_states") return states();
          if (type === "lovelace/dashboards/list")
            return Promise.reject(new Error("private"));
          return Promise.resolve([]);
        },
      },
    } as unknown as Remote,
  };
}

const states = async () => [
  { entity_id: "automation.one", state: "on", attributes: {} },
  { entity_id: "automation.two", state: "off", attributes: {} },
  { entity_id: "script.one", state: "off", attributes: {} },
  { entity_id: "light.one", state: "off", attributes: {} },
];

test("welcome shortcuts use host-issued choices and stop discovery when hidden", async () => {
  let stopped = 0;
  const home = { home: "https://house.example/private-path/", name: "<House>" };
  const nearby = { home: "https://house.local/", name: "Nearby" };
  const selected: (Home | undefined)[] = [];
  const shared = [
    { home: "https://proxy.example/a/" },
    { home: "https://proxy.example/b/" },
  ];
  knowSavedHomes([home, ...shared]);
  let scans = 0;
  const { show, look, say, messages, panel, revealed, executed } = open(
    {
      savedHomes: async () => [home, ...shared],
      discoverHomes(found: (home: Home) => void) {
        scans++;
        found(home);
        found(nearby);
        return () => {
          stopped++;
        };
      },
    },
    async (item) => {
      selected.push(item);
    },
  );
  show();
  assert.equal(revealed(), 1);
  await say("ready");
  assert.equal(scans, 1);
  assert.deepEqual(
    messages.filter((row) => row.id).map((row) => row.name),
    [home.name, ...shared.map((item) => item.home), nearby.name],
  );
  assert.doesNotMatch(panel.webview.html, /Find nearby homes/);
  look(true);
  assert.equal(scans, 1);
  assert.doesNotMatch(panel.webview.html, /<House>|private-path/);
  assert.doesNotMatch(JSON.stringify(messages), /private-path/);
  await say("https://other.example/");
  assert.deepEqual(selected, []);
  await say(messages.find((row) => row.name === home.name)!.id!);
  assert.deepEqual(selected, [home]);
  assert.equal(scans, 1);
  assert.equal(messages.at(-1)?.name, "Nearby");
  const handle = messages.at(-1)!.id!;
  look(false);
  assert.equal(stopped, 1);
  look(true);
  await say("ready");
  assert.equal(scans, 2);
  await say(handle);
  assert.deepEqual(selected, [home]);

  // The practice home needs no choice, and is not one of the homes.
  assert.match(
    panel.webview.html,
    /<button id="hallway" class="link">Try the Hallway</,
  );
  await say("hallway");
  assert.deepEqual(executed, ["spook.tryHallway"]);
  assert.deepEqual(selected, [home]);

  workspace.isTrusted = false;
  await say("ready");
  assert.equal(scans, 2);
  assert.equal(messages.at(-1)?.view, "start");
});

test("looking for homes says so once, and says when there are none", async () => {
  const nearby = { home: "http://homeassistant.local:8123/", name: "My Home" };
  let found!: (home: Home) => void;
  let finished!: () => void;
  const h = open({
    savedHomes: async () => [nearby],
    discoverHomes(...listeners) {
      [found, finished] = listeners;
      return () => {};
    },
  });
  const looking = () =>
    h
      .news()
      .filter((message) => "looking" in message)
      .map((message) => message.looking);

  await h.say("ready");
  assert.deepEqual(looking(), ["Looking for homes on your network…"]);
  finished();
  assert.deepEqual(looking(), ["No homes found on your network."]);

  // A home that is in the list already was still found.
  await h.say("ready");
  h.news();
  found(nearby);
  assert.deepEqual(h.news(), []);
  finished();
  assert.deepEqual(looking(), ["Found 1 home on your network."]);
});

test("not being able to look is not the same as finding nothing", async () => {
  const h = open({
    discoverHomes() {
      throw new Error("private");
    },
  });
  await h.say("ready");
  assert.deepEqual(h.news().at(-1), {
    looking: "Could not look for homes on your network.",
  });
});

test("connecting by address asks for one, and cancelling connects nothing", async () => {
  const selected: (Home | undefined)[] = [];
  let address: Address | undefined;
  const h = open({ askAddress: async () => address }, async (home) => {
    selected.push(home);
  });
  await h.say("connect");
  assert.deepEqual(selected, []);
  address = "http://homeassistant.local:8123/" as Address;
  await h.say("connect");
  await h.say("another");
  assert.deepEqual(selected, [{ home: address, only: address }, undefined]);
});

test("a connection shows in place, with only what is known of the home", async () => {
  const h = open({});
  await h.say("ready");
  h.news();
  const { remote } = connection(states);
  h.update(remote);
  const [first] = h.news();
  assert.deepEqual(first, {
    view: "home",
    title: "Connected to My Home",
    detail: "",
    away: false,
    offers: [
      "openAutomation",
      "openScript",
      "openDashboard",
      "openConfigurationFolder",
    ],
  });
  await flush();
  // The dashboards could not be read, so nothing is said about them.
  assert.equal(h.news().at(-1)?.detail, "2 automations, 1 script");
  assert.equal(h.revealed(), 0);

  await h.say("openAutomation");
  await h.say("openConfigurationFolder");
  await h.say("showPanel");
  assert.deepEqual(h.executed, [
    "spook.openAutomation",
    "spook.openConfigurationFolder",
    "spook.showPanel",
  ]);
});

test("a drop keeps the page and says from when it is, a goodbye clears it", async () => {
  const h = open({});
  const { remote } = connection(states);
  h.update(remote);
  await h.say("ready");
  await flush();
  h.news();

  const away: Away = {
    home: remote.home,
    name: remote.name,
    since: Date.now(),
    state: "unanswered",
  };
  h.update(undefined, away);
  const [dropped, ...rest] = h.news();
  assert.deepEqual(rest, []);
  assert.equal(dropped.view, "home");
  assert.equal(dropped.away, true);
  assert.equal(dropped.title, "My Home is not answering");
  assert.match(
    String(dropped.detail),
    /^2 automations, 1 script · .*This is how it was at/,
  );
  // Nothing opens in a home that is away. Trying again does work.
  await h.say("openAutomation");
  await h.say("tryAgain");
  assert.deepEqual(h.executed, ["spook.tryAgain"]);

  h.update();
  assert.equal(h.news().find(({ view }) => view)?.view, "start");
  h.update(undefined, away);
  assert.doesNotMatch(String(h.news()[0].detail), /automations/);
});

test("a home that is still starting is not counted yet", async () => {
  const h = open({});
  await h.say("ready");
  const { remote, requests } = connection(states);
  remote.starting = true;
  h.update(remote);
  await flush();
  assert.equal(h.news().at(-1)?.detail, "My Home is starting");
  assert.deepEqual(requests, []);
  remote.starting = false;
  h.update(remote);
  await flush();
  assert.equal(h.news().at(-1)?.detail, "2 automations, 1 script");
});

test("a late count of another home and a hidden page stay silent", async () => {
  const h = open({});
  await h.say("ready");
  let answer!: (value: unknown) => void;
  const { remote } = connection(
    () =>
      new Promise((resolve) => {
        answer = resolve;
      }),
  );
  h.update(remote);
  h.update();
  h.news();
  answer(await states());
  await flush();
  assert.deepEqual(h.news(), []);

  h.look(false);
  h.update(remote);
  assert.deepEqual(h.news(), []);
  assert.equal(h.revealed(), 0);
});

test("a connection that changes leaves the list of homes alone", async () => {
  let scans = 0;
  const h = open({
    discoverHomes() {
      scans++;
      return () => {};
    },
  });
  await h.say("ready");
  h.news();
  // A window that waits for its first connection has nothing from before.
  const away: Away = {
    home: "https://house.example/",
    name: "house.example",
    state: "reconnecting",
  };
  h.update(undefined, away);
  h.update(undefined, { ...away, state: "unanswered" });
  h.update();
  assert.deepEqual(h.news(), [
    { notice: "Reconnecting to house.example" },
    { notice: "house.example is not answering" },
    { notice: "" },
  ]);
  assert.equal(scans, 1);
});

test("what is in a home stays a list in every language", async () => {
  const api = {
    t: (text: string, count: string) => text.replace("{0}", count),
  } as unknown as typeof l10n;
  const { remote } = connection(states);
  try {
    for (const language of ["nl", "ja", "zh-cn"]) {
      initializeTranslations(language, api);
      assert.match(
        await homeContents(remote),
        /^2 automations[,、] ?1 scripts?$/,
        language,
      );
    }
  } finally {
    initializeTranslations("en", api);
  }
});
