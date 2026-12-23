import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { mock } from "node:test";
import {
  render,
  type ManagedDocument,
} from "../../../../src/editor/drafts/draft.ts";
import { memoryVersions } from "../../../../src/editor/drafts/history/memory-store.ts";
import type {
  HistoryItem,
  VersionStore,
} from "../../../../src/editor/drafts/history/versions.ts";

const stub =
  "data:text/javascript," +
  encodeURIComponent("export const window={},workspace={};");
const { window, workspace } = await import(stub);
const hooks = registerHooks({
  resolve: (name, context, next) =>
    name === "vscode" ? { url: stub, shortCircuit: true } : next(name, context),
});
const { versionKeeper } =
  await import("../../../../src/editor/drafts/history/keeper.ts");
hooks.deregister();

// Every look at the clock is a second later.
let now = 1_700_000_000_000;
mock.method(Date, "now", () => (now += 1000));

const home = "https://house.example/";
const item: HistoryItem = {
  home,
  ref: { kind: "script", id: "script.hall" },
  key: "hall",
};

function start(store: VersionStore = memoryVersions(), on = true) {
  let enabled = on;
  let change: (event: unknown) => void;
  workspace.getConfiguration = (scope: string) => {
    assert.equal(scope, "spook");
    return {
      get(key: string, fallback: boolean) {
        assert.equal(key, "drafts.undoSave");
        assert.equal(fallback, true);
        return enabled;
      },
    };
  };
  workspace.onDidChangeConfiguration = (listener: typeof change) => {
    change = listener;
    return { dispose() {} };
  };
  const keeper = versionKeeper(store);
  const origins = async () =>
    (await keeper.list(item)).versions.map(({ origin, revision }) => [
      origin,
      revision,
    ]);
  return {
    keeper,
    origins,
    turn(value: boolean) {
      enabled = value;
      change({
        affectsConfiguration: (key: string) => key === "spook.drafts.undoSave",
      });
    },
  };
}

const document = (revision: string, alias: string): ManagedDocument => ({
  key: "hall",
  revision,
  ownership: "managed",
  config: { alias },
});
const save = (revision: string, alias: string, before?: [string, string]) => ({
  text: `alias: ${alias}\n`,
  revision,
  config: { alias },
  ...(before && { before: document(...before) }),
});

test("the first save also keeps what was there before it", async () => {
  const { keeper, origins } = start();
  assert.equal(
    await keeper.saved(item, save("r2", "New", ["r1", "Old"])),
    true,
  );
  assert.deepEqual(await origins(), [
    ["saved", "r2"],
    ["before", "r1"],
  ]);
  const { versions } = await keeper.list(item);
  assert.equal(versions[0].text, "alias: New\n");
  assert.deepEqual(versions[0].changes, [{ key: "alias" }]);
  assert.equal(versions[0].name, "New");
  assert.equal(versions[1].text, render({ alias: "Old" }));
});

test("a new item has nothing before it", async () => {
  const { keeper, origins } = start();
  await keeper.saved(item, save("r1", "New"));
  assert.deepEqual(await origins(), [["saved", "r1"]]);
});

test("a change from somewhere else is kept too, and says so", async () => {
  const { keeper, origins } = start();
  await keeper.saved(item, save("r1", "One"));
  await keeper.saved(item, save("r2", "Two", ["r1", "One"]));
  assert.deepEqual(await origins(), [
    ["saved", "r2"],
    ["saved", "r1"],
  ]);

  await keeper.saved(item, save("r4", "Four", ["r3", "Three"]));
  assert.deepEqual((await origins()).slice(0, 2), [
    ["saved", "r4"],
    ["outside", "r3"],
  ]);
});

test("another revision of the same content did not come from somewhere else", async () => {
  const { keeper, origins } = start();
  await keeper.saved(item, save("r1", "One"));
  await keeper.saved(item, save("r2", "Two", ["r1b", "One"]));
  assert.deepEqual(await origins(), [
    ["saved", "r2"],
    ["saved", "r1"],
  ]);
});

test("the same text twice in a row is one version, a comment is another", async () => {
  const { keeper } = start();
  await keeper.saved(item, save("r1", "One"));
  assert.equal(
    await keeper.saved(item, save("r1", "One", ["r1", "One"])),
    true,
  );
  assert.equal((await keeper.list(item)).versions.length, 1);

  await keeper.saved(item, {
    ...save("r1", "One", ["r1", "One"]),
    text: "alias: One # mine\n",
  });
  const { versions } = await keeper.list(item);
  assert.equal(versions.length, 2);
  assert.deepEqual(versions[0].changes, []);
});

test("a deleted item stays in the list, and can be found by its name", async () => {
  const { keeper, origins } = start();
  await keeper.saved(item, save("r1", "One"));
  await keeper.deleted(item, {
    text: "alias: One\n",
    revision: "r1",
    name: "One",
  });
  // The same text, but it says that the item was deleted.
  assert.equal((await origins())[0][0], "deleted");
  const [{ item: found, newest }] = await keeper.items(home);
  assert.deepEqual(found, item);
  assert.equal(newest.name, "One");
  assert.equal(newest.origin, "deleted");
});

test("the previous version is the one before the save the draft is based on", async () => {
  const { keeper } = start();
  await keeper.saved(item, save("r2", "Two", ["r1", "One"]));
  // Saving only a comment does not change the revision.
  await keeper.saved(item, {
    ...save("r2", "Two", ["r2", "Two"]),
    text: "alias: Two # mine\n",
  });
  assert.equal((await keeper.previous(item, "r2"))?.revision, "r1");
  // Somebody saved again somewhere else. What to go back to is not known.
  assert.equal(await keeper.previous(item, "r3"), undefined);

  await keeper.deleted(item, { text: "", revision: "r2", name: "Two" });
  assert.equal(await keeper.previous(item, "r2"), undefined);
});

function broken(): VersionStore {
  const fail = async () => {
    throw new Error("Disk full");
  };
  return {
    lasting: true,
    signedIn: fail,
    add: fail,
    list: fail,
    items: fail,
    drop: fail,
    forget: fail,
    clear: fail,
  };
}

test("a history that fails never fails a save", async () => {
  const { keeper } = start(broken());
  keeper.signedIn(home, "lee");
  assert.equal(await keeper.saved(item, save("r1", "One")), false);
  assert.equal(
    await keeper.deleted(item, { text: "", revision: "r1", name: "One" }),
    false,
  );
  assert.equal(await keeper.previous(item, "r1"), undefined);
  // Somebody who asks for the list does hear about it.
  await assert.rejects(keeper.list(item), /Disk full/);
});

test("saves are kept in their order, however slow the disk is", async () => {
  const memory = memoryVersions();
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => (release = resolve));
  let waits = true;
  const { keeper, origins } = start({
    ...memory,
    async add(...args) {
      if (waits) await blocked;
      return memory.add(...args);
    },
  });
  const first = keeper.saved(item, save("r2", "Two", ["r1", "One"]));
  const second = keeper.saved(item, save("r3", "Three", ["r2", "Two"]));
  waits = false;
  release();
  await Promise.all([first, second]);
  assert.deepEqual(await origins(), [
    ["saved", "r3"],
    ["saved", "r2"],
    ["before", "r1"],
  ]);
});

test("off means that nothing is kept, and what was there is deleted", async () => {
  const { keeper, turn } = start();
  await keeper.saved(item, save("r1", "One"));
  turn(false);
  assert.equal(await keeper.saved(item, save("r2", "Two")), false);
  assert.equal(await keeper.previous(item, "r1"), undefined);
  assert.deepEqual(await keeper.items(home), []);

  turn(true);
  assert.deepEqual(await keeper.items(home), []);
  assert.equal(await keeper.saved(item, save("r3", "Three")), true);
});

test("a history that was turned off while VS Code was closed is deleted at the start", async () => {
  const memory = memoryVersions();
  await start(memory).keeper.saved(item, save("r1", "One"));
  const { keeper } = start(memory, false);
  assert.deepEqual(await keeper.items(home), []);
});

test("turning it on again uses the account of now", async () => {
  const seen: string[][] = [];
  const memory = memoryVersions();
  const { keeper, turn } = start({
    ...memory,
    signedIn: async (...args) => void seen.push(args),
  });
  turn(false);
  keeper.signedIn(home, "lee");
  turn(true);
  await keeper.items(home);
  assert.deepEqual(seen, [[home, "lee"]]);

  // Nobody is signed in any more, so there is no account to keep it for.
  await keeper.forget(home);
  turn(false);
  turn(true);
  await keeper.items(home);
  assert.equal(seen.length, 1);
});

test("not being able to delete it is said, not hidden", async () => {
  const warnings: string[] = [];
  window.showWarningMessage = (message: string) => void warnings.push(message);
  const { keeper, turn } = start(broken());
  turn(false);
  await assert.rejects(keeper.forget(home), /Disk full/);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /Could not delete all earlier versions/);
});
