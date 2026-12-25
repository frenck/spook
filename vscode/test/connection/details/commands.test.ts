import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { runInNewContext } from "node:vm";

import type { ExtensionContext } from "vscode";

import { studioHome } from "../../../src/connection/home.ts";
import { knowSavedHomes } from "../../../src/connection/home-name.ts";
import type { Remote } from "../../../src/connection/session.ts";
import { pageScript } from "../../editor/page-script.ts";
import { detailsHost } from "./panel.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
export const commands={}, env={clipboard:{}}, window={}, QuickPickItemKind={Separator:-1};
`);
const { commands, env, window } = await import(api);
const hooks = registerHooks({
  resolve(specifier, context, next) {
    return specifier === "vscode"
      ? { shortCircuit: true, url: api }
      : next(specifier, context);
  },
});
const { registerConnectionDetails } =
  await import("../../../src/connection/details/commands.ts");
hooks.deregister();

function host(home = "https://home.example/", desktop = true, saved = true) {
  const disconnected: string[] = [];
  const signedOut: Remote[] = [];
  const calls: string[] = [];
  const handlers = new Map<string, () => Promise<void>>();
  const executed: string[] = [];
  commands.registerCommand = (name: string, handler: () => Promise<void>) =>
    handlers.set(name, handler);
  commands.executeCommand = (command: string) => executed.push(command);
  const responses: Record<string, unknown> = {
    get_config: { components: ["mcp_server"] },
    "auth/current_user": { name: "Lee", is_admin: true },
  };
  const remote = {
    name: "House",
    home,
    address: home,
    client: {
      homeassistant: "2026.12.1",
      result: {
        version: "4.0",
        protocol: 1,
        capabilities: ["script.open", "editor.search"],
      },
      async request(type: string) {
        calls.push(type);
        if (!(type in responses)) throw Error("private");
        return responses[type];
      },
    },
  } as Remote;
  const state = { current: remote };
  const ui = detailsHost(window);
  const changed = registerConnectionDetails(
    {
      subscriptions: [],
      extension: { packageJSON: { version: "2.0" } },
    } as unknown as ExtensionContext,
    () => state.current,
    desktop,
    (home) => void disconnected.push(home),
    (target) =>
      saved
        ? async (active) => {
            if (active()) signedOut.push(target);
          }
        : undefined,
  );
  return {
    ...ui,
    disconnected,
    signedOut,
    changed,
    calls,
    executed,
    responses,
    state,
    show: handlers.get("spook.details")!,
  };
}

test("live details distinguish supported and missing script operations in one tab", async () => {
  const h = host();
  await h.show();
  const html = h.html();
  assert.match(html, /Connected · \d+ ms/);
  for (const text of [
    "Lee",
    "Administrator",
    "Loaded",
    "2026.12.1",
    "4.0",
    "Extension",
    "Protocol",
    "signOut",
    "openHome",
    "create, save, delete",
    "<dt>Scripts</dt><dd>open</dd>",
  ])
    assert.ok(html.includes(text), text);
  assert.doesNotMatch(html, /Session activity/i);
  await h.send("spook.signOut");
  await h.send("delete");
  await h.send("reconnect");
  assert.deepEqual(h.calls, ["get_config", "auth/current_user"]);
  assert.deepEqual(h.executed, ["spook.reconnect"]);
  await h.send("test");
  assert.equal(h.created(), 1);
  assert.equal(h.calls.length, 4);
});

test("retesting reports reduced access without raw failures or stale identity", async () => {
  const h = host(studioHome);
  h.responses["auth/current_user"] = { name: "Lee", is_admin: false };
  delete h.responses.get_config;
  await h.show();
  assert.match(h.html(), /Not an administrator/);
  assert.match(h.html(), /Connection test failed/);
  assert.doesNotMatch(h.html(), /private|signOut|studio-code-server.invalid/);
  await h.send("signOut");
  assert.deepEqual(h.executed, []);
  delete h.responses["auth/current_user"];
  await h.send("test");
  assert.match(h.html(), /Permissions unverified/);
  assert.doesNotMatch(h.html(), /Lee|private/);
});

const settle = () => new Promise((resolve) => setImmediate(resolve));

test("a report never comes from another session than the one it is about", async () => {
  const h = host();
  const first = h.show();
  h.state.current = { ...h.state.current };
  await first;
  assert.equal(h.html(), "");

  await h.show();
  h.state.current = { ...h.state.current };
  await h.send("reconnect");
  assert.deepEqual(h.executed, []);

  h.changed({ ...h.state.current, home: "https://other.example/" });
  assert.equal(h.disposed(), 1);
});

test("the report stays open while the home is away, and is read again after", async () => {
  const h = host();
  await h.show();
  const remote = h.state.current;
  const { home, name } = remote;

  h.state.current = undefined!;
  h.changed(undefined, { home, name, since: 0, state: "reconnecting" });
  assert.equal(h.disposed(), 0);
  assert.match(h.html(), /Reconnecting to House/);
  assert.doesNotMatch(h.html(), /Connected · \d+ ms|signOut/);
  h.changed(undefined, { home, name, since: 0, state: "unanswered" });
  assert.match(h.html(), /House is not answering/);
  await h.send("test");
  assert.deepEqual(h.executed, ["spook.tryAgain"]);

  h.state.current = { ...remote };
  h.changed(h.state.current);
  await settle();
  assert.match(h.html(), /Connected · \d+ ms/);
  assert.equal(h.disposed(), 0);

  h.changed(undefined, { home, name, since: 0, state: "reconnecting" });
  h.changed();
  assert.equal(h.disposed(), 1);
});

test("a home that drops before its first report still shows how to get back", async () => {
  const h = host();
  const remote = h.state.current;
  const { home, name } = remote;
  const showing = h.show();
  h.state.current = undefined!;
  h.changed(undefined, { home, name, since: 0, state: "reconnecting" });
  await showing;
  assert.match(h.html(), /Reconnecting to House/);
  assert.doesNotMatch(h.html(), /Lee|Administrator<|signOut/);
  await h.send("test");
  assert.deepEqual(h.executed, ["spook.tryAgain"]);

  h.state.current = { ...remote };
  h.changed(h.state.current);
  await settle();
  assert.match(h.html(), /Connected · \d+ ms/);
  assert.match(h.html(), /Lee/);
});

test("untrusted names render as text and hidden panels cannot run commands", async () => {
  const h = host();
  h.responses["auth/current_user"] = { name: "<script>alert(1)</script>" };
  await h.show();
  assert.match(h.html(), /&lt;script&gt;/);
  assert.doesNotMatch(h.html(), /<script>alert/);
  assert.match(h.html(), /base-uri 'none'/);
  assert.match(h.html(), /form-action 'none'/);
  assert.match(h.html(), /default-src 'none'/);
  h.panel.visible = false;
  await h.send("reconnect");
  assert.deepEqual(h.executed, []);
});

test("copy refreshes the session metrics and keeps only fixed group names", async () => {
  const { state, show, calls, executed, html, send } = host();
  const snapshot = {
    pending: 2,
    subscriptions: 3,
    count: 10,
    p50: 21,
    p95: 148,
    failed: 2,
    timeouts: 1,
    groups: [
      {
        label: "Documents",
        count: 6,
        p50: 17,
        p95: 148,
        failed: 2,
        timeouts: 1,
      },
      { label: "Home data", count: 4 },
      { label: "private command", count: 1 },
    ],
    secret: "private detail",
  };
  let latest = false;
  state.current.client.activity = () =>
    latest
      ? {
          ...snapshot,
          pending: 0,
          subscriptions: 1,
          subscriptionGroups: [
            { label: "Events", count: 1 },
            { label: "private stream", count: 2 },
          ],
        }
      : snapshot;
  const expected = [
    "Pending requests · 2",
    "Active subscriptions · 3",
    "Recent requests · 10 completed (up to 100)",
    "Latency · Median 21 ms · 95th percentile 148 ms",
    "Failures · 2 total · 1 timed out",
    "Requests · Documents · 6 requests · median 17 ms · p95 148 ms · 2 failed · 1 timed out",
    "Requests · Home data · 4",
  ];
  const copied: string[] = [];
  env.clipboard.writeText = (text: string) => copied.push(text);
  window.showInformationMessage = () => {};
  await show();
  assert.match(html(), /Documents/);
  assert.match(html(), /Median 21 ms/);
  assert.doesNotMatch(html(), /private/);
  latest = true;
  await send("copy");
  assert.deepEqual(copied, [
    [
      "Pending requests · 0",
      "Active subscriptions · 1",
      "Active · Events · 1",
      ...expected.slice(2),
    ].join("\n"),
  ]);
  assert.deepEqual(calls, ["get_config", "auth/current_user"]);
  assert.deepEqual(executed, []);
});

test("empty sessions omit latency and a stale selection never writes the clipboard", async () => {
  const { state, show, html, send } = host();
  state.current.client.activity = () => ({
    pending: 1,
    subscriptions: 0,
    count: 0,
    p50: 0,
    p95: 0,
    failed: 0,
    timeouts: 0,
    groups: [],
  });
  let writes = 0;
  env.clipboard.writeText = () => writes++;
  await show();
  assert.doesNotMatch(html(), /Latency/);
  assert.match(html(), /Copy Session Activity/);
  state.current = { ...state.current };
  await send("copy");
  assert.equal(writes, 0);
});

test("details explain a missing configuration folder and host-specific navigation", async () => {
  for (const desktop of [true, false]) {
    const h = host(undefined, desktop);
    const capabilities = h.state.current.client.result.capabilities;
    capabilities.push("editor.handoff");
    await h.show();
    const missing = () => h.html().split("Unavailable on this home")[1];
    const supported = () =>
      h
        .html()
        .split("Supported by this Spook version")[1]
        .split("</details>")[0];
    assert.match(missing(), /Spook updates and reconnect/);
    assert.match(missing(), /open the configuration folder/);
    assert.equal(
      supported().includes("open items from Home Assistant"),
      desktop,
    );
    assert.equal(
      missing().includes("open items from Home Assistant"),
      !desktop,
    );
    capabilities.push(
      "editor.folder",
      "editor.find",
      "editor.esphome",
      "editor.web_handoff",
    );
    // Only the desktop keeps homes, so a browser does not miss this.
    if (desktop) capabilities.push("editor.addresses");
    await h.show();
    assert.doesNotMatch(
      missing(),
      /open the configuration folder|<dt>Navigation/,
    );
    assert.match(supported(), /open the configuration folder/);
    assert.match(
      supported(),
      /search Home Assistant by synonym and location, find ESPHome devices, open items from Home Assistant/,
    );
    assert.equal(supported().includes("more addresses for one home"), desktop);
  }
});

test("desktop separates Disconnect from Sign Out for the displayed account without the picker", async () => {
  const h = host();
  await h.show();
  assert.match(h.html(), /data-action="disconnect"/);
  assert.match(h.html(), /Disconnect keeps your saved sign-in/);
  assert.match(h.html(), /<h2>Account<\/h2><button data-action="signOut"/);
  await h.send("disconnect");
  assert.deepEqual(h.disconnected, [h.state.current.home]);
  assert.deepEqual(h.signedOut, []);
  await h.send("signOut");
  assert.deepEqual(h.signedOut, [h.state.current]);
  assert.deepEqual(h.executed, []);
  h.state.current = { ...h.state.current };
  await h.send("signOut");
  await h.send("disconnect");
  assert.equal(h.signedOut.length, 1);
  assert.equal(h.disconnected.length, 1);
});

test("web, Studio and unsaved logins only offer Disconnect", async () => {
  for (const create of [
    () => host(undefined, false),
    () => host(studioHome),
    () => host(undefined, true, false),
  ]) {
    const h = create();
    await h.show();
    assert.doesNotMatch(h.html(), /data-action="signOut"/);
    await h.send("signOut");
    await h.send("disconnect");
    assert.deepEqual(h.disconnected, [h.state.current.home]);
    assert.deepEqual(h.signedOut, []);
  }
});

test("details say where things go and lead to the report", async () => {
  const h = host();
  await h.show();
  const [, places] = h.html().split("<h2>Where things go</h2>");
  assert.match(
    places,
    /Everything goes to your own home\. Nothing goes to anybody else\./,
  );
  assert.match(places, /<dt>Copilot<\/dt><dd>That is different/);
  await h.send("reportProblem");
  assert.deepEqual(h.executed, ["spook.reportProblem"]);
});

test("another name for the home shows up in the open page, and moves nothing in it", async (t) => {
  t.after(() => knowSavedHomes([]));
  const h = host();
  const { home } = h.state.current;
  await h.show();
  const html = h.html();
  assert.match(html, /<h1>House<\/h1>/);

  knowSavedHomes([{ home, name: "House", chosenName: "<Cabin>" }]);
  const [message] = h.posted as { name: string; status: string }[];
  assert.equal(message.name, "<Cabin>");
  assert.match(message.status, /^Connected · /);
  assert.equal(h.html(), html);

  // The page itself, with only what a rename touches.
  const heading = { textContent: "House" };
  const state = { textContent: "" };
  let receive = (_: { data: unknown }) => {};
  runInNewContext(pageScript(html), {
    acquireVsCodeApi: () => ({ postMessage() {} }),
    addEventListener(type: string, run: typeof receive) {
      if (type === "message") receive = run;
    },
    document: {
      querySelectorAll: () => [],
      querySelector: (what: string) =>
        ({ h1: heading, ".state": state })[what] ?? { dataset: { used: "" } },
    },
  });
  receive({ data: message });
  assert.equal(heading.textContent, "<Cabin>");
  assert.equal(state.textContent, message.status);

  // The address is next to it already, so a second home changes nothing.
  knowSavedHomes([
    { home, name: "House" },
    { home: "https://second.example/", name: "House" },
  ]);
  assert.equal((h.posted.at(-1) as { name: string }).name, "House");
  await h.send("test");
  assert.match(h.html(), /<h1>House<\/h1><span>https:\/\/home\.example\//);
});

test("a new report gives the button that was used its focus back, once the page has it", async () => {
  const h = host();
  function run() {
    const focused: string[] = [];
    const buttons = [
      ...h.html().matchAll(/<button[^>]*data-action="(\w+)"/g),
    ].map(([, action]) => ({
      dataset: { action },
      addEventListener() {},
      focus: () => focused.push(action),
    }));
    let focus = () => {};
    runInNewContext(pageScript(h.html()), {
      acquireVsCodeApi: () => ({ postMessage() {} }),
      addEventListener(type: string, fn: () => void, options: object) {
        if (type === "message") return;
        assert.equal(type, "focus");
        assert.deepEqual({ ...options }, { once: true });
        focus = fn;
      },
      document: {
        querySelectorAll: () => buttons,
        querySelector: () => ({
          dataset: { used: /data-used="([^"]*)"/.exec(h.html())![1] },
        }),
      },
    });
    // Nothing moves while somebody is in an editor.
    assert.deepEqual(focused, []);
    focus();
    return focused;
  }
  await h.show();
  assert.deepEqual(run(), []);
  await h.send("test");
  assert.deepEqual(run(), ["test"]);
  await h.send("<script>");
  await h.show();
  assert.deepEqual(run(), []);
  assert.doesNotMatch(h.html(), /data-used="<script>/);
});
