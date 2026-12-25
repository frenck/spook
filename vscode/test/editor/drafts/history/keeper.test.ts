import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { mock } from "node:test";

import {
  type ManagedDocument,
  render,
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

const agent = (item: ManagedDocument, ...since: string[]) => ({
  ...item,
  written: { by: "agent" as const, since },
});
const before = (revision: string, alias: string) => ({
  revision,
  text: `alias: ${alias}\n`,
});

test("a change elsewhere keeps the version from before, and the one of now", async () => {
  const { keeper, origins } = start();
  const change = {
    before: before("r1", "One # mine"),
    now: document("r2", "Two"),
    told: true,
  };
  assert.equal(await keeper.changed(item, change), true);
  assert.deepEqual(await origins(), [
    ["outside", "r2"],
    ["before", "r1"],
  ]);
  const [now, old] = (await keeper.list(item)).versions;
  // The text as it was here, with its comments.
  assert.equal(old.text, "alias: One # mine\n");
  assert.equal(old.name, "One");
  assert.deepEqual(now.changes, [{ key: "alias" }]);
  assert.equal(now.by, undefined);
  assert.equal(now.found, undefined);
  assert.equal(now.unseen, undefined);
  assert.ok(now.at > old.at);

  // Nobody needs to hear it twice, also not from the next save.
  await keeper.changed(item, change);
  await keeper.saved(item, save("r3", "Three", ["r2", "Two"]));
  assert.deepEqual(await origins(), [
    ["saved", "r3"],
    ["outside", "r2"],
    ["before", "r1"],
  ]);
});

test("an agent and the browser right after each other are two changes", async () => {
  const { keeper } = start();
  await keeper.saved(item, save("r1", "One"));
  await keeper.changed(item, {
    before: before("r1", "One"),
    now: agent(document("r2", "Two"), "r1"),
    told: true,
  });
  await keeper.changed(item, {
    before: before("r2", "Two"),
    now: document("r3", "Three"),
    told: true,
  });
  const lines = (await keeper.list(item)).versions.map((version) => [
    version.origin,
    version.revision,
    version.by,
  ]);
  assert.deepEqual(lines, [
    ["outside", "r3", undefined],
    ["outside", "r2", "agent"],
    ["saved", "r1", undefined],
  ]);
});

test("what an agent did last does not make an earlier change its own", async () => {
  const { keeper } = start();
  await keeper.saved(item, save("r1", "One"));
  // The browser made r2 out of r1, and the agent went on from there.
  await keeper.changed(item, {
    before: before("r1", "One"),
    now: agent(document("r3", "Three"), "r2"),
    told: true,
  });
  assert.equal((await keeper.list(item)).versions[0].by, undefined);
});

test("a save finds a change by an agent as well", async () => {
  const { keeper, origins } = start();
  await keeper.saved(item, save("r1", "One"));
  await keeper.saved(item, {
    ...save("r3", "Three"),
    before: agent(document("r2", "Two"), "r1"),
  });
  assert.deepEqual(await origins(), [
    ["saved", "r3"],
    ["outside", "r2"],
    ["saved", "r1"],
  ]);
  const [, found] = (await keeper.list(item)).versions;
  assert.equal(found.by, "agent");
  assert.equal(found.found, true);
});

test("a version from before that nobody read is said to be missing", async () => {
  const { keeper } = start();
  await keeper.changed(item, {
    before: { revision: "r1" },
    now: document("r2", "Two"),
    told: false,
  });
  const { versions } = await keeper.list(item);
  assert.deepEqual(
    versions.map(({ origin, unseen, found, changes }) => ({
      origin,
      unseen,
      found,
      changes,
    })),
    [{ origin: "outside", unseen: true, found: true, changes: undefined }],
  );

  // It is known when an earlier save kept it.
  const kept = start();
  await kept.keeper.saved(item, save("r1", "One"));
  await kept.keeper.changed(item, {
    before: { revision: "r1" },
    now: document("r2", "Two"),
    told: false,
  });
  const [now] = (await kept.keeper.list(item)).versions;
  assert.equal(now.unseen, undefined);
  assert.deepEqual(now.changes, [{ key: "alias" }]);
  assert.equal(await kept.keeper.find(item, "r1"), "alias: One\n");
  assert.equal(await kept.keeper.find(item, "r0"), undefined);
});

test("another name for a dashboard is not another version of it", async () => {
  const { keeper, origins } = start();
  await keeper.changed(item, {
    before: before("r1", "One"),
    now: document("r1b", "One"),
    told: true,
  });
  assert.deepEqual(await origins(), []);
});

test("two windows that see the same change tell it once", async () => {
  // Both read the list before the other one wrote in it.
  const memory = memoryVersions();
  const empty = { versions: [], unreadable: 0 };
  const late = { ...memory, list: async () => empty };
  const change = {
    before: before("r1", "One"),
    now: document("r2", "Two"),
    told: true,
  };
  await start(late).keeper.changed(item, change);
  await start(late).keeper.changed(item, change);
  const { origins, keeper } = start(memory);
  assert.deepEqual(await origins(), [
    ["outside", "r2"],
    ["before", "r1"],
  ]);

  // One that comes later finds it there.
  await keeper.changed(item, change);
  assert.equal((await memory.list(item)).versions.length, 4);
});

test("a save here that another window noticed first stays a save", async () => {
  const memory = memoryVersions();
  const other = start(memory).keeper;
  const { keeper, origins } = start(memory);
  await other.changed(item, {
    before: before("r1", "One"),
    now: document("r2", "Two"),
    told: true,
  });
  await keeper.saved(item, save("r2", "Two", ["r1", "One"]));
  assert.deepEqual(await origins(), [
    ["saved", "r2"],
    ["before", "r1"],
  ]);
  assert.equal((await keeper.previous(item, "r2"))?.revision, "r1");

  // The other way around, the window that is late says nothing.
  await other.changed(item, {
    before: before("r1", "One"),
    now: document("r2", "Two"),
    told: true,
  });
  assert.equal((await origins()).length, 2);
});

test("an item that was deleted elsewhere keeps its last version once", async () => {
  const { keeper, origins } = start();
  const last = { text: "alias: One\n", revision: "r1", name: "One" };
  await keeper.gone(item, last, "gone", true);
  await keeper.gone(item, last, "replaced", false);
  assert.deepEqual(await origins(), [["gone", "r1"]]);

  // Made again, with the same key.
  await keeper.changed(item, {
    before: before("r1", "One"),
    now: document("r2", "Two"),
    told: true,
  });
  assert.deepEqual(await origins(), [
    ["outside", "r2"],
    ["gone", "r1"],
  ]);
});

test("a deleted item that somebody made again is in the list as well", async () => {
  const { keeper, origins } = start();
  const last = { text: "alias: One\n", revision: "r1", name: "One" };
  await keeper.deleted(item, last);
  // The event about it comes in after that.
  await keeper.gone(item, last, "gone", true);
  assert.deepEqual(await origins(), [["deleted", "r1"]]);

  await keeper.changed(item, {
    before: { revision: "r1" },
    now: document("r1", "One"),
    told: true,
  });
  assert.deepEqual(await origins(), [
    ["outside", "r1"],
    ["deleted", "r1"],
  ]);
});

test("a change elsewhere is not kept when that is off", async () => {
  const { keeper, turn } = start();
  turn(false);
  const change = {
    before: before("r1", "One"),
    now: document("r2", "Two"),
    told: true,
  };
  assert.equal(await keeper.changed(item, change), false);
  assert.equal(
    await keeper.gone(item, { text: "", revision: "r1" }, "gone", true),
    false,
  );
  assert.equal(await keeper.find(item, "r1"), undefined);
  assert.deepEqual(await keeper.items(home), []);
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
  assert.equal(await keeper.find(item, "r1"), undefined);
  assert.equal(
    await keeper.changed(item, {
      before: before("r1", "One"),
      now: document("r2", "Two"),
      told: true,
    }),
    false,
  );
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
