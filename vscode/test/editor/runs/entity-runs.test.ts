import assert from "node:assert/strict";
import test from "node:test";
import { entityRuns } from "../../../src/editor/runs/run-matches.ts";

const action = {
  domain: "automation",
  item_id: "187",
  entity_id: "automation.hall",
  run_id: "first",
  timestamp: { start: "2026-01-03T10:00:00Z" },
  evidence: "target",
  path: "action/0",
  step_time: "2026-01-03T10:00:01.123456Z",
  script_execution: "finished",
};

test("entity history separates attempted actions, context and configured targets", () => {
  const result = entityRuns({
    limited: false,
    runs: [
      action,
      {
        ...action,
        run_id: "last",
        timestamp: { start: "2026-01-03T10:05:00Z" },
        evidence: "configured",
        script_execution: "failed_conditions",
      },
      {
        ...action,
        domain: "script",
        entity_id: "script.hall",
        item_id: "hall",
        run_id: "middle",
        timestamp: { start: "2026-01-03T10:01:00Z" },
        evidence: "context",
      },
    ],
  });
  assert.equal(result.limited, false);
  assert.equal(
    result.matches[2].visit?.time,
    Date.parse(action.step_time) + 0.456,
  );
  assert.deepEqual(
    result.matches.map((m) => [
      m.id,
      m.key,
      m.evidence,
      m.run.outcome,
      m.visit?.path,
    ]),
    [
      ["automation.hall", "187", "configured", "Conditions not met", undefined],
      ["script.hall", "hall", "context", "Finished", undefined],
      ["automation.hall", "187", "target", "Finished", "action/0"],
    ],
  );
});

test("incomplete or malformed evidence never becomes a clean negative result", () => {
  for (const change of [
    { entity_id: "script.hall" },
    { entity_id: "automation.hall/other" },
    { domain: "light" },
    { item_id: "" },
    { timestamp: {} },
    { run_id: null },
    { evidence: "unknown" },
  ]) {
    assert.deepEqual(
      entityRuns({ limited: false, runs: [{ ...action, ...change }] }),
      { limited: true, matches: [] },
    );
  }
  assert.deepEqual(entityRuns({ limited: true, runs: [] }), {
    limited: true,
    matches: [],
  });
  for (const invalid of [
    null,
    {},
    [],
    { runs: [] },
    { limited: false, runs: {} },
  ])
    assert.throws(() => entityRuns(invalid));
});

test("only keep safe step paths and omit raw trace contents", () => {
  const { matches } = entityRuns({
    limited: false,
    runs: [{ ...action, path: "../other", data: "private", error: "private" }],
  });
  assert.equal(matches[0].visit, undefined);
  assert.ok(!JSON.stringify(matches).includes("private"));
});
