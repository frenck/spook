import "./own-lock.ts";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { type TestContext } from "node:test";
import type { ExtensionContext } from "vscode";
import type { Remote } from "../../src/connection/session.ts";
import { homeName, knowSavedHomes } from "../../src/connection/home-name.ts";
import { rememberJoined } from "../../src/connection/joined.ts";
import { sessionWatch } from "../../src/desktop/session-watch.ts";
import { at, dialogs } from "./street.ts";

// The real desktop entry of a window, up to where it hands over its host.
const stub =
  "data:text/javascript," +
  encodeURIComponent(`
  export const commands = { ran: [], registerCommand() {}, async executeCommand(name) { commands.ran.push(name); } };
  export const env = {}, window = {}, workspace = { isTrusted: true }, shared = { aside: [], finished: 0 };
  export const ProgressLocation = {}, QuickPickItemKind = {}, UIKind = { Desktop: 1, Web: 2 }, Uri = { joinPath: () => ({ fsPath: "/nowhere" }) };
  export const register = () => ({ disconnect() {}, connect() {}, current: () => shared.current, async forgetVersions() {}, depart() {}, async keepBoth(...homes) { shared.aside.push(homes); return true; } });
  export const finishJoins = async ({ homes }) => { shared.finished = (await homes.saved()).length; };
  export const registerTerminal = {}, desktopSocket = {}, registerHandoff = {}, desktopMcp = {}, ownContract = {}, offerJoin = {},
    clearHomePins = async () => {}, connectionUI = {}, CancellationTokenSource = {}, withHomeLock = change => change();
`);
const { commands, shared, window } = await import(stub);
// The lock between windows is a real file, which takes real time. The clock of
// these tests does not wait for that, and other tests can hold the lock.
const hooks = registerHooks({
  resolve(name, context, next) {
    return [
      "vscode",
      "./extension.ts",
      "./connection/controller.ts",
      "./desktop/join.ts",
      "./home-lock.ts",
      "./desktop/terminal/profile.ts",
      "./desktop/socket.ts",
      "./desktop/handoff/receiver.ts",
      "./desktop/mcp-proxy.ts",
      "./desktop/connections/ui.ts",
      "./editor/workspace/clear-pins.ts",
    ].includes(name)
      ? { url: stub, shortCircuit: true }
      : next(name, context);
  },
});
const { activate } = await import("../../src/desktop.ts");
const { Homes, sessionKey } = await import("../../src/desktop/homes.ts");
hooks.deregister();

const local = at("http://192.168.1.10:8123/");
const outside = at("https://home.example/");
const saved = [
  { home: local, clientId: "client", refreshToken: "local" },
  { home: outside, clientId: "client", refreshToken: "outside" },
];

const [gone, kept] = saved;

// What all windows of one computer share.
function computer() {
  const values = new Map([[sessionKey, JSON.stringify(saved)]]);
  const listeners = new Set<(event: { key: string }) => void>();
  const write = async (key: string, value?: string) => {
    if (value === undefined) values.delete(key);
    else values.set(key, value);
    for (const listener of [...listeners]) listener({ key });
  };
  const memento = (entries: [string, unknown][] = []) => {
    const kept = new Map(entries);
    return {
      get: (key: string) => kept.get(key),
      update: async (key: string, value: unknown) => void kept.set(key, value),
      keys: () => [...kept.keys()],
    };
  };
  return {
    memento,
    globalState: memento(),
    secrets: {
      get: async (key: string) => values.get(key),
      store: write,
      delete: async (key: string) => write(key),
      onDidChange(listener: (event: { key: string }) => void) {
        listeners.add(listener);
        return { dispose: () => listeners.delete(listener) };
      },
    },
  };
}

const flush = async () => {
  for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
};

function open(t: TestContext, connected?: string) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const shares = computer();
  const { globalState, secrets, memento } = shares;
  const workspaceState = memento([["spook.connectedHome", local]]);
  shared.current = connected && { home: connected };
  commands.ran.length = 0;
  activate({
    subscriptions: [],
    globalState,
    workspaceState,
    secrets,
  } as unknown as ExtensionContext);
  return { ...shares, workspaceState, ...dialogs(window) };
}

test("a window whose home was joined elsewhere is told once, and can reload", async (t) => {
  const h = open(t, local);
  h.answers.push("Reload Window");
  const homes = new Homes(h.secrets);
  await rememberJoined(h.globalState as never, local, outside);
  await homes.join(kept, gone);
  // The sign-in is gone, so the connection is as well.
  shared.current = undefined;
  t.mock.timers.tick(2000);
  await flush();
  assert.equal(h.asked.length, 1);
  assert.match(h.asked[0].message, /was joined with/);
  assert.deepEqual(shared.aside, [[local, outside]]);
  assert.deepEqual(commands.ran, ["workbench.action.reloadWindow"]);

  await homes.rename(outside, "Cabin");
  t.mock.timers.tick(2000);
  await flush();
  assert.equal(h.asked.length, 1);
});

test("a window that starts goes on with homes that did not move all the way", async (t) => {
  shared.finished = 0;
  open(t);
  await flush();
  assert.equal(shared.finished, 2);
});

test("a window of another home hears nothing about it", async (t) => {
  const h = open(t, "https://third.example/");
  await rememberJoined(h.globalState as never, local, outside);
  await new Homes(h.secrets).join(kept, gone);
  t.mock.timers.tick(2000);
  await flush();
  assert.deepEqual(h.asked, []);
});

test("two windows can use one home through different addresses", async () => {
  const { secrets } = computer();
  const homes = new Homes(secrets);
  await homes.addAddress(local, "local", at("https://b.example/"));
  const closed: string[] = [];
  const windows = [local, at("https://b.example/")].map((address) => ({
    home: local,
    address,
    client: { close: () => closed.push(address) },
  }));
  for (const remote of windows)
    await sessionWatch(
      secrets as never,
      homes,
      local,
      "local",
    )(remote as unknown as Remote);

  // Another order, or an address less, closes neither of them.
  await homes.moveAddress(local, "local", local, 1);
  await homes.removeAddress(local, "local", local);
  await flush();
  assert.deepEqual(closed, []);

  // Forgetting the home takes all of its addresses, in both windows.
  await homes.forget(local, "local");
  await flush();
  assert.equal(closed.length, 2);
});

test("a slow first look at the saved homes never undoes a later rename", async (t) => {
  t.after(() => knowSavedHomes([]));
  const { secrets, globalState, memento } = computer();
  const homes = new Homes(secrets);
  await homes.rename(local, "Old");
  const { get } = secrets;
  const slow: (() => void)[] = [];
  secrets.get = async (key) => {
    const value = await get(key);
    await new Promise<void>((resolve) => slow.push(resolve));
    return value;
  };
  activate({
    subscriptions: [],
    globalState,
    workspaceState: memento(),
    secrets,
  } as unknown as ExtensionContext);
  await flush();
  const before = slow.splice(0);
  secrets.get = get;

  await homes.rename(local, "New");
  await flush();
  assert.equal(homeName(local), "New");
  for (const answer of before) answer();
  await flush();
  assert.equal(homeName(local), "New");
});
