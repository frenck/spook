import assert from "node:assert/strict";
import test from "node:test";

import type { Remote } from "../../../src/connection/session.ts";
import { homeReader } from "../../../src/editor/used-by/home.ts";

const remote = (home: string) => ({ home }) as Remote;

test("asks once, and says so when the answer is there", async () => {
  let changes = 0;
  let asked = 0;
  const reader = homeReader(() => changes++);
  const read = () => reader.read("a", async () => ++asked);
  // Without a connection there is nobody to ask, and that is not an answer.
  assert.deepEqual(read(), {
    value: undefined,
    problem: undefined,
    reading: false,
  });
  reader.changeHome(remote("x"), "x");
  assert.equal(read().reading, true);
  assert.equal(read().reading, true);
  await reader.settled();
  assert.deepEqual([read().value, asked, changes], [1, 1, 1]);
});

test("keeps the old answer while it asks again, and when that fails", async () => {
  const reader = homeReader(() => {});
  reader.changeHome(remote("x"), "x");
  let answer = async () => "first";
  const read = () => reader.read("a", () => answer());
  read();
  await reader.settled();
  reader.refresh();
  answer = async () => {
    throw new Error("busy");
  };
  assert.deepEqual([read().value, read().reading], ["first", true]);
  await reader.settled();
  assert.deepEqual(
    [read().value, read().problem, read().reading],
    ["first", "busy", false],
  );
});

test("a home that drops keeps its answers, another home does not", async () => {
  const reader = homeReader(() => {});
  reader.changeHome(remote("x"), "x");
  const read = () => reader.read("a", async ({ home }) => home);
  read();
  await reader.settled();
  reader.changeHome(undefined, "x");
  assert.deepEqual([read().value, read().reading], ["x", false]);
  // Back again, so it asks again. Until then the old answer is there.
  reader.changeHome(remote("x"), "x");
  assert.deepEqual([read().value, read().reading], ["x", true]);
  await reader.settled();
  reader.changeHome(remote("y"), "y");
  assert.equal(read().value, undefined);
  await reader.settled();
  assert.equal(read().value, "y");
});

test("an answer for the home before this one is thrown away", async () => {
  const reader = homeReader(() => {});
  reader.changeHome(remote("x"), "x");
  let finish = (_: string) => {};
  reader.read("a", () => new Promise((resolve) => (finish = resolve)));
  await Promise.resolve();
  reader.changeHome(remote("y"), "y");
  finish("of x");
  await reader.settled();
  assert.equal(reader.known("a"), false);
});

test("does not ask again for what nobody looks at any more", async () => {
  const reader = homeReader(() => {});
  reader.changeHome(remote("x"), "x");
  reader.read("a", async () => 1);
  await reader.settled();
  reader.refresh();
  reader.refresh();
  assert.equal(reader.known("a"), false);
});

test("one question at a time", async () => {
  const reader = homeReader(() => {});
  reader.changeHome(remote("x"), "x");
  let busy = 0;
  let most = 0;
  for (const key of ["a", "b", "c"])
    reader.read(key, async () => {
      most = Math.max(most, ++busy);
      await new Promise((resolve) => setTimeout(resolve, 1));
      busy--;
    });
  await reader.settled();
  assert.equal(most, 1);
});
