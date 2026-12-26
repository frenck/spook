import assert from "node:assert/strict";
import test from "node:test";

import {
  migrationEvidence,
  migrationImports,
} from "../../../src/editor/home/migration-evidence.ts";

const imported = {
  domain: "example",
  source: "import",
  state: "loaded",
  disabled_by: null,
};

test("only enabled, loaded imports supply evidence, with no entry details retained", async () => {
  const entries = [
    { ...imported, title: "Private title", entry_id: "one" },
    { ...imported, entry_id: "two" },
    { ...imported, domain: "custom_example" },
    { ...imported, domain: "disabled", disabled_by: "user" },
    { ...imported, domain: "manual", source: "user" },
    { ...imported, domain: "discovered", source: "zeroconf" },
    ...[
      "setup_retry",
      "migration_error",
      "setup_error",
      "not_loaded",
      "failed_unload",
    ].map((state) => ({ ...imported, domain: state, state })),
  ];
  const result = await migrationEvidence({
    async request<T>() {
      return entries as T;
    },
  });
  assert.deepEqual(result, new Set(["example", "custom_example"]));
});

test("each check requests the unfiltered list and drops previous evidence on failure or removal", async () => {
  const calls: unknown[][] = [];
  const client = {
    async request<T>(...args: unknown[]) {
      calls.push(args);
      if (calls.length === 2) throw new Error("disconnected");
      return (calls.length === 1 ? [imported] : []) as T;
    },
  };
  assert.deepEqual(await migrationEvidence(client), new Set(["example"]));
  assert.equal(await migrationEvidence(client), undefined);
  assert.deepEqual(await migrationEvidence(client), new Set());
  assert.deepEqual(calls, Array(3).fill(["config_entries/get"]));
});

test("missing and malformed entry metadata never establish migration", async () => {
  for (const rows of [
    null,
    { entries: [imported] },
    [null],
    [imported, { ...imported, domain: "example.bad" }],
    [{ ...imported, disabled_by: undefined }],
    [{ ...imported, disabled_by: false }],
    [{ ...imported, state: undefined }],
    [{ ...imported, source: undefined }],
  ]) {
    assert.equal(
      await migrationEvidence({
        async request<T>() {
          return rows as T;
        },
      }),
      undefined,
    );
  }
});

function watchImports() {
  const events: ((event: unknown) => void)[] = [];
  const stopped: number[] = [];
  const watch = migrationImports({
    async request() {
      return assert.fail("A watch should not poll for entries");
    },
    async subscribe(type, fields, listener) {
      assert.equal(type, "config_entries/subscribe");
      assert.deepEqual(fields, {});
      const index = events.push(listener) - 1;
      return () => stopped.push(index);
    },
  });
  return { ...watch, events, stopped };
}

const first = { ...imported, entry_id: "one" };
const second = { ...imported, entry_id: "two" };

test("two documents share one watch until the last closes and track imports by entry", async () => {
  const watch = watchImports();
  const updates: string[] = [];
  const closeA = watch.observeImports(() => updates.push("a"));
  const closeB = watch.observeImports(() => updates.push("b"));
  assert.equal(watch.events.length, 1);
  const emit = watch.events[0];
  emit([
    { type: null, entry: first },
    { type: null, entry: second },
  ]);
  assert.deepEqual(await watch.importedDomains(), new Set(["example"]));
  assert.deepEqual(updates, ["a", "b"]);
  closeA();
  assert.deepEqual(watch.stopped, []);
  emit([{ type: "removed", entry: first }]);
  assert.deepEqual(await watch.importedDomains(), new Set(["example"]));
  emit([{ type: "updated", entry: { ...second, disabled_by: "user" } }]);
  assert.deepEqual(await watch.importedDomains(), new Set());
  assert.deepEqual(updates, ["a", "b", "b"]);
  emit([{ type: "added", entry: first }]);
  assert.deepEqual(await watch.importedDomains(), new Set(["example"]));
  emit([{ type: "removed", entry: first }]);
  assert.deepEqual(await watch.importedDomains(), new Set());
  closeB();
  assert.deepEqual(watch.stopped, [0]);
});

test("a document reopened before subscription confirmation ignores the previous watch", async () => {
  const watch = watchImports();
  const close = watch.observeImports(() => assert.fail("closed document"));
  close();
  let changes = 0;
  const closeAgain = watch.observeImports(() => changes++);
  watch.events[1]([{ type: null, entry: second }]);
  watch.events[0]([{ type: null, entry: { ...first, domain: "old" } }]);
  watch.events[0](null);
  assert.deepEqual(await watch.importedDomains(), new Set(["example"]));
  assert.equal(changes, 1);
  assert.deepEqual(watch.stopped, [0]);
  closeAgain();
  assert.deepEqual(watch.stopped, [0, 1]);
});

test("a denied subscription triggers revalidation with fresh unfiltered requests", async () => {
  const calls: unknown[][] = [];
  const watch = migrationImports({
    async subscribe() {
      throw new Error("unauthorized");
    },
    async request<T>(...args: unknown[]) {
      calls.push(args);
      if (calls.length > 1) throw new Error("unauthorized");
      return [imported] as T;
    },
  });
  let changes = 0;
  const close = watch.observeImports(() => changes++);
  await Promise.resolve();
  assert.equal(changes, 1);
  assert.deepEqual(await watch.importedDomains(), new Set(["example"]));
  assert.equal(await watch.importedDomains(), undefined);
  assert.deepEqual(calls, [["config_entries/get"], ["config_entries/get"]]);
  close();
});
