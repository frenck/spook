import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after, mock } from "node:test";

// The lock is one place for the whole computer, so these get one of their own.
const folder = await mkdtemp(join(tmpdir(), "spook-lock-"));
for (const name of ["TMPDIR", "TMP", "TEMP"]) process.env[name] = folder;
const lock = join(folder, "spook-homes-" + (process.getuid?.() ?? "user"));
after(() => rm(folder, { recursive: true, force: true }));

// The files are real, and the time between two looks at them is not.
mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
const { withHomeLock } = await import("../../src/desktop/home-lock.ts");
async function moveOn(until: () => boolean) {
  while (!until()) {
    mock.timers.tick(50);
    // Not the one of node:timers/promises: an import of that before the clock is
    // replaced leaves the lock with the real one.
    await new Promise((resolve) => setImmediate(resolve));
  }
}

for (const [what, owner] of [
  // After a crash, its number can be of something else that runs for months.
  ["the number of another program", process.pid + "-0a1b2c3d"],
  ["no number at all", "something else"],
])
  test(`a lock that was left behind with ${what} goes`, async () => {
    await mkdir(lock);
    await writeFile(join(lock, owner), "");
    let result: unknown;
    void withHomeLock(async () => "changed").then(
      (value) => (result = value),
      (error) => (result = error),
    );
    await moveOn(() => !!result);
    assert.equal(result, "changed");
    assert.deepEqual(await readdir(folder), []);
  });

test("a window that takes long over a change keeps its lock", async () => {
  const order: string[] = [];
  let finish!: () => void;
  const slow = withHomeLock(async () => {
    order.push("slow");
    await new Promise<void>((resolve) => (finish = resolve));
    order.push("slow is done");
  });
  await moveOn(() => order.length === 1);

  let refused: unknown;
  void withHomeLock(async () => void order.push("other")).catch(
    (error) => (refused = error),
  );
  await moveOn(() => !!refused);
  assert.deepEqual(order, ["slow"]);

  finish();
  await slow;
  assert.deepEqual(order, ["slow", "slow is done"]);
  assert.deepEqual(await readdir(folder), []);
});

test("a change that lost its lock still counts", async () => {
  const result = await withHomeLock(async () => {
    await rm(lock, { recursive: true });
    return "changed";
  });
  assert.equal(result, "changed");
});
