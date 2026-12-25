import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";

import { saysGoodbye } from "../../src/connection/reasons.ts";
import { type Remote, Session } from "../../src/connection/session.ts";
import {
  desktopMcpGrant,
  sessionWatch,
} from "../../src/desktop/session-watch.ts";
import { fakeRemote } from "../home.ts";

const home = "https://house.example/ha/";
const saved = {
  home,
  name: "House",
  clientId: "editor",
  refreshToken: "first",
};

function fixture() {
  const listeners = new Set<(event: { key: string }) => void>();
  const secrets = {
    onDidChange(listener: (event: { key: string }) => void) {
      listeners.add(listener);
      return {
        dispose() {
          listeners.delete(listener);
        },
      };
    },
  };
  const state = {
    reads: [] as string[],
    closes: 0,
    read: async (): Promise<typeof saved | undefined> => saved,
  };
  const homes = {
    async get(address: string) {
      state.reads.push(address);
      return state.read();
    },
  };
  const remote = fakeRemote({
    home,
    client: {
      close() {
        state.closes++;
      },
    },
  });
  const watcher = sessionWatch(secrets, homes, home, saved.refreshToken);
  function change(key = "spook.session") {
    for (const listener of listeners) listener({ key });
  }
  return {
    remote,
    start: () => watcher(remote),
    state,
    change,
    listeners,
    watcher,
  };
}

test("a token replaced before the watch starts rejects the connection and releases listeners", async () => {
  const { start, state, listeners } = fixture();
  state.read = async () => ({ ...saved, refreshToken: "replacement" });
  await assert.rejects(start(), { code: "auth_invalid" });
  assert.equal(listeners.size, 0);
});

for (const reason of ["removed", "replaced"]) {
  test(
    "a session " + reason + " by another window closes the remote once",
    async () => {
      const { start, state, change, listeners } = fixture();
      const subscription = await start();
      assert.deepEqual(state.reads, [home]);
      state.read = async () =>
        reason === "removed"
          ? undefined
          : { ...saved, refreshToken: "replacement" };
      change();
      change();
      await setImmediate();
      change();
      await setImmediate();
      assert.equal(state.closes, 1);
      subscription.dispose();
      assert.equal(listeners.size, 0);
    },
  );
}

test("unrelated secrets, renames and transient read failures leave the watch active", async () => {
  const { start, state, change } = fixture();
  const subscription = await start();
  change("spook.draft.example");
  await setImmediate();
  assert.deepEqual(state.reads, [home]);
  state.read = async () => ({ ...saved, name: "Renamed" });
  change();
  await setImmediate();
  state.read = async () => {
    throw new Error("Storage unavailable");
  };
  change();
  await setImmediate();
  assert.deepEqual(state.reads, [home, home, home]);
  assert.equal(state.closes, 0);
  state.read = async () => undefined;
  change();
  await setImmediate();
  assert.equal(state.closes, 1);
  subscription.dispose();
});

test("disposing a watch ignores a pending read reporting sign-out", async () => {
  const { start, state, change, listeners } = fixture();
  const subscription = await start();
  let resolve!: () => void;
  state.read = () =>
    new Promise((done) => {
      resolve = () => done(undefined);
    });
  change();
  await setImmediate();
  assert.deepEqual(state.reads, [home, home]);
  subscription.dispose();
  assert.equal(listeners.size, 0);
  resolve();
  await setImmediate();
  assert.equal(state.closes, 0);
});

test("external sign-out retires the connected session without automatic reconnection", async () => {
  const { watcher, change, state, listeners } = fixture();
  const changes: (Remote | undefined)[] = [];
  const session = new Session((next, lost) => {
    // A removed login is a goodbye, so nothing connects again.
    assert.ok(!lost || saysGoodbye(lost.reason));
    changes.push(next);
  });
  const connected = await session.switchTo(
    async (closed) =>
      fakeRemote({ home, client: { close: () => closed("closed") } }),
    undefined,
    watcher,
  );
  assert.equal(session.current, connected);
  state.read = async () => undefined;
  change();
  await setImmediate();
  assert.equal(session.current, undefined);
  assert.equal(listeners.size, 0);
  assert.deepEqual(changes, [connected, undefined]);
});

test("MCP access is bound to the watched account across refresh and disposal", async (t) => {
  const { remote, start, state } = fixture();
  const signal = new AbortController().signal;
  assert.equal(await desktopMcpGrant(remote, signal), undefined);
  const sub = await start();
  let change = false;
  t.mock.method(globalThis, "fetch", async (url: URL, options: RequestInit) => {
    assert.equal(String(url), home + "auth/token");
    assert.equal(options.redirect, "error");
    if (change)
      state.read = async () => ({ ...saved, refreshToken: "replacement" });
    return Response.json({ access_token: "short-lived", expires_in: 1800 });
  });
  assert.equal(
    (await desktopMcpGrant(remote, signal))?.accessToken,
    "short-lived",
  );
  change = true;
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 1800000 });
  assert.equal(await desktopMcpGrant(remote, signal), undefined);
  sub.dispose();
  state.read = async () => saved;
  assert.equal(await desktopMcpGrant(remote, signal), undefined);
});

test("cancelling a repair leaves a concurrent MCP refresh alive", async (t) => {
  const { remote, start } = fixture();
  const subscription = await start();
  const repair = new AbortController();
  let finish!: (value: Response) => void;
  const request = t.mock.method(
    globalThis,
    "fetch",
    async (_url: URL, init: RequestInit) => {
      return new Promise<Response>((resolve, reject) => {
        finish = resolve;
        init.signal?.addEventListener("abort", () =>
          reject(new Error("cancelled")),
        );
      });
    },
  );
  const result = assert.rejects(
    remote.repairRequest!(undefined, {}, repair.signal),
  );
  const other = desktopMcpGrant(remote, new AbortController().signal);
  await setImmediate();
  repair.abort();
  await result;
  finish(Response.json({ access_token: "fresh", expires_in: 1800 }));
  assert.equal((await other)?.accessToken, "fresh");
  assert.equal(request.mock.callCount(), 1);
  subscription.dispose();
});
