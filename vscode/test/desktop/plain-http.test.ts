import "./own-lock.ts";

import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { type TestContext } from "node:test";

import type { ExtensionContext, MessageItem } from "vscode";

import type { ConnectionHost } from "../../src/connection/controller.ts";
import { sessionKey } from "../../src/desktop/homes.ts";

// The real desktop entry, up to where it hands its host to the rest.
const stub =
  "data:text/javascript," +
  encodeURIComponent(`
  export const commands = { registerCommand(name, run) { commands[name] = run; } };
  export const env = {}, window = {}, workspace = {}, shared = {};
  export const ownContract = async () => ({}), offerJoin = async () => {}, finishJoins = async () => {}, ProgressLocation = {}, QuickPickItemKind = {}, UIKind = { Desktop: 1, Web: 2 }, Uri = { parse: value => value, joinPath: () => ({ fsPath: "/nowhere" }) };
  export const register = (context, host) => {
    shared.host = host;
    return { disconnect() {}, connect() {}, current() {}, async forgetVersions(home) { (shared.forgotten ??= []).push(home); }, depart: (home, action, leave) => leave() };
  };
  export const registerTerminal = {}, desktopSocket = {}, registerHandoff = {}, desktopMcp = {},
    // No home answers. Really looking for one takes seconds, on a real network.
    probeWebSocket = async () => { throw new Error("nobody there"); },
    clearHomePins = async () => {}, connectionUI = {}, CancellationTokenSource = {};
`);
const { commands, window, workspace, shared, connectionUI } = await import(
  stub
);
const hooks = registerHooks({
  resolve(name, context, next) {
    return [
      "vscode",
      "./extension.ts",
      "./connection/controller.ts",
      "./desktop/join.ts",
      "./desktop/terminal/profile.ts",
      "./desktop/socket.ts",
      "./desktop/handoff/receiver.ts",
      "./desktop/mcp-proxy.ts",
      "./desktop/connections/ui.ts",
      "./desktop/diagnosis.ts",
      "./editor/workspace/clear-pins.ts",
    ].includes(name)
      ? { url: stub, shortCircuit: true }
      : next(name, context);
  },
});
const { activate } = await import("../../src/desktop.ts");
hooks.deregister();

const home = "http://homeassistant.local:8123/";

const state = () => {
  const kept = new Map<string, unknown>();
  return {
    get: (key: string) => kept.get(key),
    update: async (key: string, value: unknown) => void kept.set(key, value),
    keys: () => [...kept.keys()],
  };
};

function start(t: TestContext, saved: object[]) {
  const secrets = new Map([[sessionKey, JSON.stringify(saved)]]);
  const asked: { message: string; detail: string; actions: string[] }[] = [];
  const sent: string[] = [];
  let answer: string | undefined;
  workspace.isTrusted = true;
  window.showWarningMessage = async (
    message: string,
    { detail }: { detail: string },
    ...items: MessageItem[]
  ) => {
    asked.push({ message, detail, actions: items.map(({ title }) => title) });
    return items.find(({ title }) => title === answer);
  };
  t.mock.method(globalThis, "fetch", async (url: URL) => {
    sent.push(url.href);
    return Response.json({ access_token: "fresh" });
  });
  activate({
    subscriptions: [],
    globalState: state(),
    workspaceState: state(),
    secrets: {
      get: async (key: string) => secrets.get(key),
      store: async (key: string, value: string) => void secrets.set(key, value),
      delete: async (key: string) => void secrets.delete(key),
      onDidChange: () => ({ dispose() {} }),
    },
  } as unknown as ExtensionContext);
  const host: ConnectionHost = shared.host;
  return {
    host,
    // What somebody answers counts for one attempt.
    signIn: (home: string) =>
      host.signIn({ home }, new AbortController().signal, () => {}),
    asked,
    sent,
    saved: () => JSON.parse(secrets.get(sessionKey) ?? "[]"),
    answer: (title?: string) => {
      answer = title;
    },
  };
}

const login = { home, clientId: "client", refreshToken: "private" };
const signal = new AbortController().signal;

test("plain HTTP asks every time, and never connects by itself", async (t) => {
  const h = start(t, [login]);
  assert.equal(await h.signIn(home), undefined);
  assert.deepEqual(h.sent, []);
  assert.deepEqual(h.asked[0].actions, [
    "Connect",
    "Connect and Remember for This Home",
  ]);
  assert.match(h.asked[0].detail, /Others on the network may read/);
  assert.match(h.asked[0].detail, /another network can have a home/);

  h.answer("Connect");
  assert.ok(await h.signIn(home));
  assert.ok(await h.signIn(home));
  assert.equal(h.asked.length, 3);
  assert.equal(await h.host.mayResume?.(home), false);

  // The saved sign-in is not even sent.
  h.sent.length = 0;
  assert.equal(await h.host.refresh(home, signal), undefined);
  assert.deepEqual(h.sent, []);
  assert.deepEqual(h.saved(), [login]);
});

test("the remembered choice is for one home, until that sign-in is gone", async (t) => {
  const other = "http://192.168.1.10:8123/";
  const h = start(t, [login, { ...login, home: other }]);
  h.answer("Connect and Remember for This Home");
  assert.ok(await h.signIn(home));
  assert.ok(await h.signIn(home));
  assert.equal(h.asked.length, 1);
  assert.equal(await h.host.mayResume?.(home), true);
  assert.equal(await h.host.mayResume?.(other), false);
  assert.ok(await h.host.refresh(home, signal));
  assert.equal(await h.host.refresh(other, signal), undefined);

  // Signing out does not ask what was answered already.
  const messages: string[] = [];
  connectionUI.info = connectionUI.warn = (text: string) => messages.push(text);
  connectionUI.pickHome = async (list: { home: string }[]) =>
    list.find((entry) => entry.home === home);
  await commands["spook.signOut"]();
  assert.equal(h.asked.length, 1);
  assert.equal(messages.length, 1);
  assert.deepEqual(
    h.saved().map((entry: { home: string }) => entry.home),
    [other],
  );
  assert.equal(await h.host.mayResume?.(home), false);
});

test("HTTPS and loopback addresses never ask", async (t) => {
  const homes = ["https://home.example/", "http://localhost:8123/"];
  const h = start(
    t,
    homes.map((home) => ({ ...login, home })),
  );
  for (const address of homes) {
    assert.ok(await h.signIn(address));
    assert.ok(await h.host.refresh(address, signal));
  }
  assert.deepEqual(h.asked, []);
});
