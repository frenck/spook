import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { Session, type Remote } from "../../src/connection/session.ts";
import { sessionWatch } from "../../src/desktop/session-watch.ts";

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
  const remote = {
    home,
    client: {
      close() {
        state.closes++;
      },
    },
  } as unknown as Remote;
  const watcher = sessionWatch(secrets, homes, home, saved.refreshToken);
  function change(key = "spook.session") {
    for (const listener of listeners) listener({ key });
  }
  return { start: () => watcher(remote), state, change, listeners, watcher };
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
      await tick();
      change();
      await tick();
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
  await tick();
  assert.deepEqual(state.reads, [home]);
  state.read = async () => ({ ...saved, name: "Renamed" });
  change();
  await tick();
  state.read = async () => {
    throw new Error("Storage unavailable");
  };
  change();
  await tick();
  assert.deepEqual(state.reads, [home, home, home]);
  assert.equal(state.closes, 0);
  state.read = async () => undefined;
  change();
  await tick();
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
  await tick();
  assert.deepEqual(state.reads, [home, home]);
  subscription.dispose();
  assert.equal(listeners.size, 0);
  resolve();
  await tick();
  assert.equal(state.closes, 0);
});

test("external sign-out retires the connected session without automatic reconnection", async () => {
  const { watcher, change, state, listeners } = fixture();
  const changes: (Remote | undefined)[] = [];
  const session = new Session(
    (next) => changes.push(next),
    () => assert.fail("unexpected reconnect"),
  );
  const connected = await session.switchTo(
    async (closed) =>
      ({
        home,
        client: { close: () => closed("closed") },
      }) as unknown as Remote,
    undefined,
    watcher,
  );
  assert.equal(session.current, connected);
  state.read = async () => undefined;
  change();
  await tick();
  assert.equal(session.current, undefined);
  assert.equal(listeners.size, 0);
  assert.deepEqual(changes, [connected, undefined]);
});
