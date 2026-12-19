import assert from "node:assert/strict";
import test from "node:test";
import type { Remote } from "../../../src/connection/session.ts";
import {
  automationRoots,
  recentRuns,
} from "../../../src/editor/runs/run-tree.ts";

function fixture(trace: unknown) {
  const calls: [string, unknown][] = [];
  const remote = {
    client: {
      result: { capabilities: ["automation.open", "automation.categories"] },
      async request(type: string, fields: unknown) {
        calls.push([type, fields]);
        if (type === "spook/editor/automation_categories")
          return [
            {
              entity_id: "automation.hall",
              category_id: "lights",
              name: "Lighting",
            },
          ];
        if (type === "get_states")
          return [
            {
              entity_id: "automation.hall",
              state: "on",
              attributes: { id: "77", friendly_name: "Hall", icon: "mdi:lamp" },
            },
            { entity_id: "automation.unnamed", state: "off", attributes: {} },
            { entity_id: "script.other", attributes: { id: "99" } },
          ];
        if (type === "trace/list") {
          if (trace instanceof Error) throw trace;
          return trace;
        }
        throw new Error("Unexpected request");
      },
    },
  } as unknown as Remote;
  return { remote, calls };
}

const run = {
  domain: "automation",
  item_id: "77",
  run_id: "first",
  timestamp: { start: "2026-03-01T04:30:00Z" },
  script_execution: "finished",
};

test("the runs view groups only automations without requesting traces until expansion", async () => {
  const { remote, calls } = fixture([
    run,
    { ...run, item_id: "other" },
    {
      ...run,
      run_id: "second",
      timestamp: { start: "2026-03-01T04:31:00Z" },
      script_execution: "error",
    },
  ]);
  const [category, other] = await automationRoots(remote);
  assert.ok("children" in category);
  assert.equal(category.label, "Lighting");
  const [file] = category.children;
  assert.equal(file.icon, "mdi:lamp");
  assert.equal(file.status, "Enabled");
  assert.ok("ref" in other);
  assert.equal(other.status, "Disabled");
  assert.deepEqual(await recentRuns(other), [
    { message: "An automation ID is required to record runs." },
  ]);
  assert.deepEqual(calls.map(([type]) => type).sort(), [
    "get_states",
    "spook/editor/automation_categories",
  ]);
  const rows = await recentRuns(file);
  assert.equal(calls.length, 3);
  assert.deepEqual(calls.at(-1), [
    "trace/list",
    { domain: "automation", item_id: "77" },
  ]);
  assert.deepEqual(
    rows.map(
      (row) =>
        "match" in row && [
          row.match.id,
          row.match.key,
          row.match.run.id,
          row.match.run.outcome,
        ],
    ),
    [
      ["automation.hall", "77", "second", "Failed"],
      ["automation.hall", "77", "first", "Finished"],
    ],
  );
});

test("missing recordings and failed requests show distinct messages", async () => {
  for (const [value, expected] of [
    [[], "No recorded runs"],
    [new Error("private"), "Could not load runs. Refresh to retry."],
    [null, "Could not load runs. Refresh to retry."],
  ] as const) {
    const { remote } = fixture(value);
    const [category] = await automationRoots(remote);
    assert.ok("children" in category);
    assert.deepEqual(await recentRuns(category.children[0]), [
      { message: expected },
    ]);
  }
});

test("expanding an automation only shows the 25 most recent runs", async () => {
  const { remote } = fixture(
    Array.from({ length: 50 }, (_, i) => ({
      ...run,
      run_id: String(i),
      timestamp: { start: new Date(1000 * i).toISOString() },
    })),
  );
  const [category] = await automationRoots(remote);
  assert.ok("children" in category);
  const rows = await recentRuns(category.children[0]);
  assert.equal(rows.length, 25);
  assert.ok("match" in rows[0]);
  assert.equal(rows[0].match.run.id, "49");
});

test("filter complete history by recorded outcome before capping results", async () => {
  const states = [
    "failed_conditions",
    "not_triggered",
    "failed_single",
    "failed_max_runs",
    "cancelled",
    "aborted",
    "error",
    "disallowed_recursion_detected",
    "unknown",
    "running",
    ...Array(30).fill("finished"),
  ];
  const recordings = states.map((status, i) => ({
    ...run,
    run_id: String(i),
    timestamp: { start: new Date(i * 1000).toISOString() },
    script_execution: status,
    state: status === "running" ? "running" : "stopped",
  }));
  const { remote } = fixture([
    ...recordings,
    recordings[6],
    { ...run, item_id: "other" },
  ]);
  const [category] = await automationRoots(remote);
  assert.ok("children" in category);
  const [file] = category.children;
  for (const [filter, expected] of [
    ["Conditions not met", ["0"]],
    ["Not triggered", ["1"]],
    ["Skipped", ["3", "2"]],
    ["Cancelled", ["4"]],
    ["Aborted", ["5"]],
    ["Errors", ["7", "6"]],
    ["Unknown outcome", ["8"]],
    ["Running", ["9"]],
  ] as const) {
    const rows = await recentRuns(file, filter);
    assert.deepEqual(
      rows.flatMap((row) => ("match" in row ? [row.match.run.id] : [])),
      expected,
      filter,
    );
    assert.deepEqual(rows.at(-1), {
      message:
        expected.length === 1
          ? "1 match · 40 recorded runs"
          : "2 matches · 40 recorded runs",
    });
  }
  const finished = await recentRuns(file, "Finished");
  assert.equal(finished.length, 26);
  assert.deepEqual(finished.at(-1), {
    message: "Showing 25 of 30 matches · 40 recorded runs",
  });
});

test("distinguish zero matches from absent or unusable trace evidence", async () => {
  for (const [raw, message] of [
    [[run], "0 matches · 1 recorded run"],
    [[], "No recorded runs"],
    [[{ ...run, timestamp: null }], "No usable run records"],
    [new Error("private"), "Could not load runs. Refresh to retry."],
  ] as const) {
    const [category] = await automationRoots(fixture(raw).remote);
    assert.ok("children" in category);
    assert.deepEqual(await recentRuns(category.children[0], "Errors"), [
      { message },
    ]);
  }
});
