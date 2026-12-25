import assert from "node:assert/strict";
import test from "node:test";

import {
  nameProblem,
  scratchStore,
  UnreadableStore,
} from "../../../src/editor/scratchpad/store.ts";
import { fakeMemento, fakeSecrets } from "../../storage.ts";
import { EventEmitter } from "../../vscode.ts";

// What VS Code keeps, seen from one or more windows.
function device() {
  const secrets = new Map<string, string>();
  const state = new Map<string, unknown>();
  const changes = new EventEmitter<{ key: string }>();
  let clock = 0;
  function window(own = secrets, onLost = () => {}) {
    return scratchStore(fakeSecrets(own, changes), fakeMemento(state), {
      now: () => ++clock,
      patience: 0,
      onLost,
    });
  }
  return { secrets, state, window };
}

test("the last one comes back, and only its text and name are kept", async () => {
  const { window, secrets, state } = device();
  const store = window();
  assert.equal(await store.last(), undefined);
  const { id } = await store.add({ text: "{{ 1 }}" });
  await store.write(id, "{{ 2 }}", "{{ 1 }}");
  assert.equal(await store.rename(id, "Two"), true);

  const later = window();
  const last = await later.last();
  assert.deepEqual(last, { id, name: "Two", text: "{{ 2 }}", at: 2 });
  assert.deepEqual([...secrets.keys()], ["spook.scratches"]);
  // Where it is not encrypted, there is only a number.
  assert.deepEqual([...state], [["spook.scratchesCount", 3]]);
});

test("a new one never throws away what somebody wrote", async () => {
  const store = device().window();
  const example = await store.add({ text: "example", untouched: true });
  const mine = await store.add({ text: "{{ x }}" });
  const blank = await store.add({ text: "" });
  const open = await store.add({ text: "from yaml", untouched: true });
  await store.add({ text: "last" }, (id) => id === open.id);
  const ids = (await store.list()).map(({ id }) => id);
  assert.ok(!ids.includes(example.id));
  assert.ok(!ids.includes(blank.id));
  assert.ok(ids.includes(mine.id));
  assert.ok(ids.includes(open.id));

  await store.write(open.id, "changed", "from yaml");
  await store.add({ text: "one more" });
  assert.ok((await store.list()).some(({ id }) => id === open.id));
});

test("two windows keep both texts", async () => {
  const { window } = device();
  const [here, there] = [window(), window()];
  const { id } = await here.add({ text: "start" });
  await there.write(id, "theirs", "start");
  const { scratch, theirs } = await here.write(id, "mine", "start");
  assert.equal(scratch.text, "mine");
  assert.equal(theirs?.text, "theirs");
  assert.equal((await there.list()).length, 2);

  // What is the same needs no copy.
  const same = await there.write(id, "mine", "theirs");
  assert.equal(same.theirs, undefined);
});

test("two windows that write at the same time lose nothing", async () => {
  const { window } = device();
  const store = window();
  await Promise.all(
    Array.from({ length: 20 }, (_, at) => store.add({ text: "text " + at })),
  );
  assert.equal((await store.list()).length, 20);
});

test("a tab of a browser that is behind writes nothing", async () => {
  const { window, secrets } = device();
  const first = window();
  const { id } = await first.add({ text: "one" });
  // Every tab has its own copy of the storage, from when it opened.
  const behind = window(new Map(secrets));
  assert.equal((await behind.read(id))?.text, "one");
  await first.write(id, "two", "one");
  await assert.rejects(behind.write(id, "three", "one"), UnreadableStore);
  await assert.rejects(behind.list(), UnreadableStore);
  assert.equal((await first.read(id))?.text, "two");

  // After a reload it reads what is there.
  const reloaded = window(new Map(secrets));
  assert.equal((await reloaded.read(id))?.text, "two");
});

test("what cannot be read is not called empty", async () => {
  const { window, secrets } = device();
  const store = window();
  await store.add({ text: "one" });
  secrets.set("spook.scratches", "{ broken");
  await assert.rejects(store.last(), UnreadableStore);
  secrets.clear();
  await assert.rejects(store.last(), UnreadableStore);
  await store.startOver();
  assert.equal(await store.last(), undefined);
});

test("VS Code that lost its secrets says so once, and goes on", async () => {
  const { window, secrets } = device();
  const first = window();
  const { id } = await first.add({ text: "one" });
  const earlier = new Map(secrets);
  await first.write(id, "two", "one");
  for (const [left, texts] of [
    [earlier, ["one"]],
    [new Map<string, string>(), []],
  ] as const) {
    const lost: number[] = [];
    const later = window(left, () => lost.push(1));
    const found = (await later.list()).map(({ text }) => text);
    assert.deepEqual(found, texts);
    await later.add({ text: "new" });
    assert.equal((await later.last())?.text, "new");
    assert.equal(lost.length, 1);
  }
});

test("a deleted one can come back, also when its name is taken", async () => {
  const store = device().window();
  const { id } = await store.add({ text: "one" });
  await store.rename(id, "Kitchen");
  const removed = await store.remove(id);
  assert.equal(await store.last(), undefined);
  await store.putBack(removed!);
  assert.equal((await store.last())?.name, "Kitchen");

  const again = await store.remove(id);
  const other = await store.add({ text: "two" });
  await store.rename(other.id, "kitchen");
  await store.putBack(again!);
  assert.deepEqual(await store.last(), { id, text: "one", at: 1 });
});

test("writing in a deleted one keeps the text", async () => {
  const store = device().window();
  const { id } = await store.add({ text: "one" });
  await store.remove(id);
  await store.write(id, "two", "one");
  assert.equal((await store.read(id))?.text, "two");
});

test("a name is used once", async () => {
  const store = device().window();
  const one = await store.add({ text: "1" });
  const two = await store.add({ text: "2" });
  await store.rename(one.id, "Kitchen");
  assert.equal(await store.rename(two.id, "KITCHEN"), false);
  assert.equal(await store.rename(one.id, "kitchen"), true);
  const others = await store.list();
  assert.match(nameProblem(" Kitchen ", others) ?? "", /already/);
  assert.match(nameProblem(" ", others) ?? "", /plain name/);
  assert.match(nameProblem("a\u202eb", others) ?? "", /plain name/);
  assert.equal(nameProblem("Living/room 照明", others), undefined);
});
