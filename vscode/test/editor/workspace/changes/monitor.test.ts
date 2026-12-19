import assert from "node:assert/strict";
import test from "node:test";
import { monitorDrafts } from "../../../../src/editor/workspace/changes/monitor.ts";

const empty = { found: [], unreadable: false };
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

test("load on show, debounce changes and let an explicit refresh take priority", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let reads = 0;
  const results: boolean[] = [];
  const monitor = monitorDrafts(
    async () => ({ found: [], unreadable: reads++ }),
    (result) => results.push(result.unreadable),
  );
  monitor.changed();
  monitor.refresh();
  t.mock.timers.tick(1000);
  assert.equal(reads, 0);
  monitor.visible(true);
  monitor.visible(true);
  assert.equal(reads, 1);
  await flush();
  monitor.changed();
  t.mock.timers.tick(150);
  monitor.changed();
  t.mock.timers.tick(150);
  assert.equal(reads, 1);
  t.mock.timers.tick(50);
  await flush();
  monitor.changed();
  monitor.refresh();
  assert.equal(reads, 3);
  t.mock.timers.tick(1000);
  await flush();
  assert.deepEqual(results, [false, true, true]);
  monitor.dispose();
});

test("serialize slow reads and discard superseded results before publishing", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pending: (() => void)[] = [];
  const results: unknown[] = [];
  const monitor = monitorDrafts(
    () => new Promise((resolve) => pending.push(() => resolve(empty))),
    (result) => results.push(result),
  );
  monitor.visible(true);
  monitor.refresh();
  monitor.refresh();
  assert.equal(pending.length, 1);
  pending.shift()!();
  await flush();
  assert.equal(pending.length, 1);
  monitor.changed();
  t.mock.timers.tick(1000);
  assert.equal(pending.length, 1);
  pending.shift()!();
  await flush();
  assert.equal(pending.length, 1);
  monitor.changed();
  pending.shift()!();
  await flush();
  assert.equal(pending.length, 0);
  assert.deepEqual(results, []);
  t.mock.timers.tick(200);
  pending.shift()!();
  await flush();
  assert.deepEqual(results, [empty]);
  monitor.dispose();
});

test("hide and dispose cancel pending work, including late failures", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let reads = 0;
  const results: unknown[] = [];
  const monitor = monitorDrafts(
    async () => {
      reads++;
      throw new Error("private recovery data");
    },
    (result) => results.push(result),
  );
  monitor.visible(true);
  monitor.visible(false);
  await flush();
  assert.deepEqual(results, []);
  monitor.visible(true);
  await flush();
  monitor.changed();
  monitor.visible(false);
  t.mock.timers.tick(1000);
  assert.equal(reads, 2);
  monitor.visible(true);
  monitor.dispose();
  monitor.visible(true);
  monitor.refresh();
  monitor.changed();
  t.mock.timers.tick(1000);
  await flush();
  assert.equal(reads, 3);
  assert.deepEqual(results, [{ found: [], unreadable: true }]);
});
