import assert from "node:assert/strict";
import test from "node:test";

import type { Remote } from "../../../src/connection/session.ts";
import {
  foldRuns,
  homeRuns,
  itemRuns,
  runIcon,
} from "../../../src/editor/runs/run-list.ts";
import type { RunMatch } from "../../../src/editor/runs/run-matches.ts";
import { SpookTooOld } from "../../../src/editor/too-old.ts";

function fixture(answer: unknown, capabilities = ["recent.runs"]) {
  const calls: [string, unknown][] = [];
  const remote = {
    client: {
      result: { capabilities },
      async request(type: string, fields: unknown) {
        calls.push([type, fields]);
        return answer;
      },
    },
  } as unknown as Remote;
  return { remote, calls };
}

const row = {
  domain: "automation",
  item_id: "77",
  entity_id: "automation.hall",
  run_id: "first",
  timestamp: { start: "2026-03-01T04:30:00Z" },
  script_execution: "finished",
};

test("one request brings the runs of the whole home, filtered over there", async () => {
  const { remote, calls } = fixture({
    limited: true,
    kept: { "automation.hall": 5, "script.odd": "many" },
    runs: [row, { ...row, run_id: "second", script_execution: "aborted" }],
  });
  const list = await homeRuns(remote, "all");
  assert.deepEqual(
    list.matches.map(({ id, key, run }) => [id, key, run.id, run.outcome]),
    [
      ["automation.hall", "77", "first", "Finished"],
      ["automation.hall", "77", "second", "Aborted"],
    ],
  );
  assert.equal(list.limited, true);
  assert.deepEqual([...list.keeps], [["automation.hall", 5]]);

  await homeRuns(remote, "errors");
  await homeRuns(remote, "conditions");
  assert.deepEqual(calls, [
    ["spook/editor/recent_runs", {}],
    ["spook/editor/recent_runs", { only: "errors" }],
    ["spook/editor/recent_runs", { only: "conditions" }],
  ]);
});

test("what ended a run comes from the home, because the list of Home Assistant cannot tell", async () => {
  const aborted = { ...row, script_execution: "aborted" };
  const { remote } = fixture({
    limited: false,
    runs: [
      { ...aborted, run_id: "a", failed: true },
      { ...aborted, run_id: "b", by_condition: true },
      { ...row, run_id: "c", state: "running", cut_off: true },
    ],
  });
  const { matches } = await homeRuns(remote, "all");
  assert.deepEqual(
    matches.map(({ run }) => [run.id, run.outcome, run.failed]).sort(),
    [
      ["a", "Failed", true],
      ["b", "Stopped by a condition", false],
      ["c", "Cut off", false],
    ],
  );
});

test("an item is asked for by what it is stored under, or by its entity without that", async () => {
  const { remote, calls } = fixture({
    limited: false,
    runs: [],
    kept: { "script.hall": 0 },
    why: "keeps_none",
  });
  const item = { domain: "script", id: "script.hall" } as const;
  const list = await itemRuns(remote, item, "old_name");
  assert.equal(list.keeps, 0);
  assert.deepEqual(list.why, { reason: "keeps_none" });
  await itemRuns(remote, item);
  assert.deepEqual(calls, [
    ["spook/editor/recent_runs", { domain: "script", item_id: "old_name" }],
    ["spook/editor/recent_runs", { entity_id: "script.hall" }],
  ]);
});

test("a reason that is not known is never made up", async () => {
  const item = { domain: "automation", id: "automation.hall" } as const;
  for (const [answer, expected] of [
    [{ why: "off" }, { reason: "off" }],
    [
      { why: "not_loaded", load_error: "No such entity" },
      { reason: "not_loaded", problem: "No such entity" },
    ],
    [{ why: "gone fishing", load_error: "x" }, { reason: "unknown" }],
    [{}, { reason: "unknown" }],
  ] as const) {
    const { remote } = fixture({ limited: false, runs: [], ...answer });
    assert.deepEqual((await itemRuns(remote, item, "77")).why, expected);
  }
});

test("an older Spook still has the runs of one item, and says when it cannot", async () => {
  const item = { domain: "automation", id: "automation.hall" } as const;
  const { remote, calls } = fixture([row, row], []);
  const list = await itemRuns(remote, item, "77");
  assert.deepEqual(calls, [
    ["trace/list", { domain: "automation", item_id: "77" }],
  ]);
  assert.equal(list.matches.length, 1);
  assert.deepEqual([list.keeps, list.why.reason], [undefined, "unknown"]);
  await assert.rejects(itemRuns(remote, item), SpookTooOld);
  await assert.rejects(itemRuns(fixture(null, []).remote, item, "77"));
});

function match(id: string, start: number, outcome = "Finished"): RunMatch {
  const failed = outcome === "Failed";
  return {
    domain: "automation",
    id,
    key: id,
    run: { id: id + start, start, outcome, failed },
  };
}

test("runs of one item go together at its newest, and a failed one stays out", () => {
  const rows = foldRuns([
    match("a", 9),
    match("b", 8),
    match("a", 7),
    match("a", 6, "Failed"),
    match("a", 5, "Running"),
    match("b", 4),
    match("c", 3),
    match("a", 2, "Conditions not met"),
  ]);
  assert.deepEqual(
    rows.map((entry) =>
      entry.kind === "fold"
        ? [entry.item.id, ...entry.runs.map(({ run }) => run.start)]
        : entry.match.run.id,
    ),
    [["a", 9, 7, 2], ["b", 8, 4], "a6", "a5", "c3"],
  );
});

test("every way a run can end has a mark of its own", () => {
  assert.equal(runIcon(match("a", 1, "Failed")), "error");
  assert.equal(runIcon(match("a", 1)), "pass");
  assert.equal(
    runIcon(match("a", 1, "Stopped by a condition")),
    "circle-outline",
  );
  assert.equal(runIcon(match("a", 1, "Something new")), "history");
});
