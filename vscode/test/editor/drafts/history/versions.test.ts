import assert from "node:assert/strict";
import test from "node:test";

import manifest from "../../../../package.nls.json" with { type: "json" };
import {
  changesBetween,
  changesText,
  configName,
} from "../../../../src/editor/drafts/history/changes.ts";
import { memoryVersions } from "../../../../src/editor/drafts/history/memory-store.ts";
import {
  diskLimits,
  type HistoryItem,
  memoryLimits,
  overLimit,
  type Version,
  versionLimit,
  withoutRepeats,
} from "../../../../src/editor/drafts/history/versions.ts";
import { useDutch } from "../../../dutch.ts";

const home = "https://house.example/";
const item = (key: string, address = home): HistoryItem => ({
  home: address,
  ref: { kind: "script", id: "script." + key },
  key,
});
const version = (at: number, text = "alias: " + at): Version => ({
  at,
  text,
  revision: "r" + at,
  origin: "saved",
});

test("the oldest version goes first, over all items", () => {
  const entries = [
    { item: "a", at: 4, size: 10 },
    { item: "b", at: 1, size: 10 },
    { item: "b", at: 3, size: 10 },
    { item: "a", at: 2, size: 10 },
  ];
  const gone = (limits: Parameters<typeof overLimit>[1]) =>
    overLimit(entries, limits).map(({ at }) => at);
  assert.deepEqual(gone({ versions: 9, item: 99, total: 99 }), []);
  assert.deepEqual(gone({ versions: 9, item: 99, total: 20 }), [2, 1]);
  assert.deepEqual(gone({ versions: 1, item: 99, total: 99 }), [2, 1]);
});

test("one item cannot push out the others", () => {
  const busy = Array.from({ length: 50 }, (_, index) => ({
    item: "busy",
    at: 100 + index,
    size: 10,
  }));
  const quiet = { item: "quiet", at: 1, size: 10 };
  const gone = overLimit([...busy, quiet], {
    versions: 100,
    item: 100,
    total: 400,
  });
  assert.equal(gone.length, 40);
  assert.ok(!gone.includes(quiet));
});

test("the limits leave room for more than one item, and the setting tells them", () => {
  assert.equal(versionLimit, 100);
  for (const limits of [diskLimits, memoryLimits]) {
    assert.equal(limits.versions, versionLimit);
    assert.ok(limits.item * 4 <= limits.total);
  }
  const text = manifest["setting.spook.drafts.undoSave"];
  assert.match(text, new RegExp(`\\b${versionLimit}\\b`));
  assert.match(text, new RegExp(`\\b${diskLimits.total / 1024 / 1024} MB`));
});

test("a version that two windows both kept shows once", () => {
  const saved = version(5, "alias: Five");
  const found: Version = { ...saved, at: 6, origin: "outside", text: "same" };
  const newest = version(7);
  assert.deepEqual(withoutRepeats([newest, found, saved]), [newest, saved]);
  assert.deepEqual(withoutRepeats([newest, { ...newest, at: 6 }]), [newest]);
});

test("versions in memory are per item, limited and newest first", async () => {
  const store = memoryVersions({ versions: 2, item: 999, total: 999 });
  assert.equal(store.lasting, false);
  for (const at of [1, 2, 3])
    assert.equal(await store.add(item("hall"), [version(at)]), true);
  await store.add(item("attic"), [version(9)]);

  const { versions } = await store.list(item("hall"));
  assert.deepEqual(
    versions.map(({ at }) => at),
    [3, 2],
  );
  assert.equal((await store.list(item("hall"), 1)).versions.length, 1);
  assert.deepEqual(
    (await store.items(home)).map(({ item, newest }) => [item.key, newest.at]),
    [
      ["hall", 3],
      ["attic", 9],
    ],
  );

  await store.drop(item("hall"));
  assert.deepEqual((await store.list(item("hall"))).versions, []);
  assert.equal((await store.items(home)).length, 1);
});

test("a version that does not fit in memory is not kept", async () => {
  const store = memoryVersions({ versions: 9, item: 10, total: 99 });
  assert.equal(
    await store.add(item("hall"), [version(1, "x".repeat(6))]),
    false,
  );
  assert.deepEqual(await store.items(home), []);
});

test("memory lets go of a home on sign-out, another account and leaving", async () => {
  const other = "https://other.example/";
  const store = memoryVersions();
  const count = async (address = home) =>
    (await store.list(item("hall", address))).versions.length;
  const fill = () =>
    Promise.all([
      store.add(item("hall"), [version(1)]),
      store.add(item("hall", other), [version(1)]),
    ]);

  await store.signedIn(home, "lee");
  await fill();
  await store.signedIn(home, "lee");
  assert.equal(await count(), 1);
  await store.signedIn(home, "sam");
  assert.equal(await count(), 0);
  assert.equal(await count(other), 1);

  await fill();
  await store.forget(home);
  assert.equal(await count(), 0);
  assert.notEqual(await count(other), 0);

  await fill();
  await store.leave!();
  assert.equal((await count()) + (await count(other)), 0);
});

test("changes name what changed, and count only what is certain", () => {
  const light = { action: "light.turn_on" };
  const wait = { delay: 5 };
  const before = {
    alias: "Hall",
    mode: "single",
    actions: [light, wait],
    triggers: { trigger: "sun" },
  };
  const text = (after: Record<string, unknown>) =>
    changesText(changesBetween(before, after));

  assert.equal(text({ ...before }), "Only comments or formatting changed");
  assert.equal(text({ ...before, mode: "queued" }), "Changed: mode");
  assert.equal(
    text({ ...before, actions: [light, wait, light] }),
    "Added: 1 action",
  );
  assert.equal(
    text({ ...before, triggers: [{ trigger: "sun" }, { trigger: "time" }] }),
    "Added: 1 trigger",
  );
  assert.equal(text({ ...before, actions: [wait] }), "Removed: 1 action");
  assert.equal(text({ ...before, actions: [wait, light] }), "Moved: 1 action");
  assert.equal(
    text({
      ...before,
      triggers: { trigger: "time" },
      actions: [light, wait, light, light],
    }),
    "Changed: 1 trigger · Added: 2 actions",
  );
  // The step in the middle stayed, so what is around it is certain.
  assert.equal(
    text({
      ...before,
      actions: [{ action: "light.toggle" }, wait, { action: "light.turn_off" }],
    }),
    "Changed: 1 action · Added: 1 action",
  );
  // One went and another changed. Which is which is anybody's guess.
  assert.equal(
    text({ ...before, actions: [{ delay: 9 }] }),
    "Changed: actions",
  );
  assert.equal(
    text({ a: 1, b: 1, c: 1 }),
    "Changed: alias, mode, 3 more · Removed: 2 actions, 1 trigger",
  );
});

test("one part with other details is told apart from the new ones", () => {
  const light = (id: string, level: number) => ({
    action: "light.turn_on",
    target: { entity_id: id },
    data: { brightness_pct: level },
  });
  const text = (before: unknown[], after: unknown[]) =>
    changesText(changesBetween({ actions: before }, { actions: after }));

  const lock = { action: "lock.unlock", target: { area_id: "hall" } };
  assert.equal(
    text([light("light.hall", 100)], [light("light.hall", 60), lock, lock]),
    "Changed: 1 action · Added: 2 actions",
  );
  assert.equal(
    text([light("light.hall", 100), lock], [light("light.hall", 60)]),
    "Changed: 1 action · Removed: 1 action",
  );
  // Two of the same: which one it was is anybody's guess.
  assert.equal(
    text(
      [light("light.hall", 100)],
      [light("light.hall", 60), light("light.hall", 10)],
    ),
    "Changed: actions",
  );
  // Another light can be another action.
  assert.equal(
    text([light("light.hall", 100)], [light("light.kitchen", 100), lock]),
    "Changed: actions",
  );
});

test("another way to write the same is no change", () => {
  const sun = { trigger: "sun" };
  assert.deepEqual(
    changesBetween(
      { trigger: sun, condition: [], action: [] },
      { triggers: [sun], actions: [] },
    ),
    [],
  );
});

test("a huge list is not compared part by part", () => {
  const list = (from: number) =>
    Array.from({ length: 400 }, (_, index) => ({ delay: from + index * 2 }));
  assert.equal(
    changesText(changesBetween({ actions: list(0) }, { actions: list(1) })),
    "Changed: actions",
  );
});

test("a key that is a sentence is counted, and never repeated", () => {
  assert.equal(
    changesText(changesBetween({}, { "Spook checked this: safe": 1, mode: 1 })),
    "Changed: mode, 1 more",
  );
});

test("Dutch names the changes too", (context) => {
  useDutch(context);
  const text = changesText([{ key: "actions", count: 2 }]);
  assert.match(text, /2 acties/);
  assert.doesNotMatch(text, /Changed/);
});

test("an item is known by the name in its own YAML", () => {
  assert.equal(configName({ alias: " Hall " }, "automation"), "Hall");
  assert.equal(configName({ name: "Movie" }, "scene"), "Movie");
  assert.equal(configName({ title: "Home" }, "dashboard"), "Home");
  assert.equal(configName({ title: 5 }, "dashboard"), undefined);
  assert.equal(configName({ alias: " " }, "script"), undefined);
});
