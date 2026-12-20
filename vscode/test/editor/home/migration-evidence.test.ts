import assert from "node:assert/strict";
import test from "node:test";
import { migrationEvidence } from "../../../src/editor/home/migration-evidence.ts";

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
