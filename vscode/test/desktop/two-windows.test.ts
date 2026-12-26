import "./own-lock.ts";

import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import type { ExtensionContext } from "vscode";

import { homeName, knowSavedHomes } from "../../src/connection/home-name.ts";
import type { ConnectionHost } from "../../src/connection/host.ts";
import { rememberJoined } from "../../src/connection/joined.ts";
import { sessionWatch } from "../../src/desktop/session-watch.ts";
import { fakeVscode } from "../fake-vscode.ts";
import { fakeRemote } from "../home.ts";
import { fakeMemento, fakeSecrets } from "../storage.ts";
import { Uri } from "../vscode.ts";
import { turns as flush } from "../wait-for.ts";
import { desktopEntry } from "./entry.ts";
import { at, dialogs } from "./street.ts";

// The real desktop entry of a window, up to where it hands over its host.
const { commands, window } = fakeVscode({
  commands: {
    ran: [],
    executeCommand: async (name) => void commands.ran.push(name),
  },
  workspace: { isTrusted: true },
});
let current: { home: string } | undefined;
let finished = 0;
let host: ConnectionHost;
const offered: object[] = [];
const aside: string[][] = [];
const { activate } = await desktopEntry(
  (_: ExtensionContext, given: ConnectionHost) => {
    host = given;
    return {
      disconnect() {},
      connect() {},
      current: () => current,
      async forgetVersions() {},
      depart() {},
      async keepBoth(...homes: string[]) {
        aside.push(homes);
        return true;
      },
    };
  },
  {
    "./desktop/connections/offer-address.ts": {
      addressOffer: () => ({
        later: (remote) => void offered.push(remote),
        dispose() {},
      }),
    },
    "./desktop/join.ts": {
      async finishJoins({ homes }) {
        finished = (await homes.saved()).length;
      },
      offerJoin() {},
    },
    // The lock between windows is a real file, which takes real time. The clock
    // of these tests does not wait for that, and other tests can hold the lock.
    "./home-lock.ts": { withHomeLock: (change) => change() },
  },
);
const { Homes, sessionKey } = await import("../../src/desktop/homes.ts");

const local = at("http://192.168.1.10:8123/");
const outside = at("https://home.example/");
const saved = [
  { home: local, clientId: "client", refreshToken: "local" },
  { home: outside, clientId: "client", refreshToken: "outside" },
];

const [gone, kept] = saved;

// What all windows of one computer share.
function computer() {
  return {
    globalState: fakeMemento(),
    secrets: fakeSecrets(new Map([[sessionKey, JSON.stringify(saved)]])),
  };
}

function open(t: TestContext, connected?: string) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const shares = computer();
  const workspaceState = fakeMemento(new Map([["spook.connectedHome", local]]));
  current = connected ? { home: connected } : undefined;
  commands.ran.length = 0;
  activate({
    subscriptions: [],
    ...shares,
    workspaceState,
    globalStorageUri: Uri.file("/nowhere"),
  } as unknown as ExtensionContext);
  return { ...shares, workspaceState, ...dialogs(window) };
}

test("a window whose home was joined elsewhere is told once, and can reload", async (t) => {
  const h = open(t, local);
  h.answers.push("Reload Window");
  const homes = new Homes(h.secrets);
  await rememberJoined(h.globalState, local, outside);
  await homes.join(kept, gone);
  // The sign-in is gone, so the connection is as well.
  current = undefined;
  t.mock.timers.tick(2000);
  await flush();
  assert.equal(h.asked.length, 1);
  assert.match(h.asked[0].message, /was joined with/);
  assert.deepEqual(aside, [[local, outside]]);
  assert.deepEqual(commands.ran, ["workbench.action.reloadWindow"]);

  await homes.rename(outside, "Cabin", "outside");
  t.mock.timers.tick(2000);
  await flush();
  assert.equal(h.asked.length, 1);
});

test("a window that starts goes on with homes that did not move all the way", async (t) => {
  finished = 0;
  open(t);
  await flush();
  assert.equal(finished, 2);
});

test("a home is not offered another address right after signing in to it", async (t) => {
  open(t);
  const { signal } = new AbortController();
  const remote = fakeRemote({ home: local, address: local });
  await host.recognise!(remote, { login: true, asked: true, signal });
  assert.deepEqual(offered, []);
  await host.recognise!(remote, { login: false, asked: false, signal });
  assert.deepEqual(offered, [remote]);
});

test("a window of another home hears nothing about it", async (t) => {
  const h = open(t, "https://third.example/");
  await rememberJoined(h.globalState, local, outside);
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
  const dropped: string[] = [];
  const windows = [local, at("https://b.example/")].map((address) =>
    fakeRemote({
      home: local,
      address,
      client: {
        close: () => closed.push(address),
        drop: () => dropped.push(address),
      },
    }),
  );
  for (const remote of windows)
    await sessionWatch(secrets, homes, local, "local")(remote);

  // Another order means nothing to either of them.
  await homes.moveAddress(local, "local", local, 1);
  await flush();
  assert.deepEqual([closed, dropped], [[], []]);

  // The window that used the address comes back through the other one.
  await homes.removeAddress(local, "local", local);
  await flush();
  assert.deepEqual([closed, dropped], [[], [local]]);

  // Forgetting the home takes all of its addresses.
  await homes.forget(local, "local");
  await flush();
  assert.deepEqual([closed, dropped], [["https://b.example/"], [local]]);
});

test("a slow first look at the saved homes never undoes a later rename", async (t) => {
  t.after(() => knowSavedHomes([]));
  const { secrets, globalState } = computer();
  const homes = new Homes(secrets);
  await homes.rename(local, "Old", "local");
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
    workspaceState: fakeMemento(),
    globalStorageUri: Uri.file("/nowhere"),
    secrets,
  } as unknown as ExtensionContext);
  await flush();
  const before = slow.splice(0);
  secrets.get = get;

  await homes.rename(local, "New", "local");
  await flush();
  assert.equal(homeName(local), "New");
  for (const answer of before) answer();
  await flush();
  assert.equal(homeName(local), "New");
});
