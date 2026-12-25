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

function extended(extra: Record<string, unknown>) {
  return entityRuns({ limited: false, runs: [{ ...action, ...extra }] })
    .matches[0];
}

test("target visits preserve repeated steps, exact timestamps and legacy selection", () => {
  const match = extended({
    shared_context: true,
    visits_limited: false,
    visits: [
      action,
      { path: action.path, step_time: "2026-01-03T10:00:01.123457Z" },
      {
        path: "sequence/2/choose/0/sequence/1",
        step_time: action.step_time,
        data: "private",
      },
    ],
  });
  const time = Date.parse(action.step_time);
  assert.deepEqual(match.visit, { path: action.path, time: time + 0.456 });
  assert.deepEqual(match.visits, [
    match.visit,
    { path: action.path, time: time + 0.457 },
    { path: "sequence/2/choose/0/sequence/1", time: time + 0.456 },
  ]);
  assert.equal(match.visitsLimited, false);
  assert.equal(match.sharedContext, true);
  assert.equal(extended({}).visits, undefined);
});

test("reject malformed or ambiguous target visit lists without losing the run", () => {
  const visits = Array.from({ length: 25 }, (_, i) => ({
    path: "action/" + i,
    step_time: action.step_time,
  }));
  assert.equal(extended({ visits, visits_limited: true }).visits?.length, 25);
  for (const invalid of [
    null,
    [],
    "private",
    [...visits, { ...action, path: "action/25" }],
    [action, null],
    [action, { ...action, step_time: "2026-01-03T11:00:01.123456+01:00" }],
    [{ ...action, step_time: "invalid" }],
    ...[
      "trigger/0",
      "condition/0",
      "action/../secret",
      "sequence/",
      "action/1//2",
    ].map((path) => [{ ...action, path }]),
  ]) {
    const match = extended({ visits: invalid, visits_limited: false });
    assert.equal(match.visits, undefined);
    assert.equal(match.visitsLimited, true);
    assert.equal(match.visit?.path, action.path);
  }
  assert.equal(extended({ path: "trigger/0" }).visit, undefined);
  assert.deepEqual(
    extended({ shared_context: "true", visits_limited: 1 }),
    extended({}),
  );
});

test("context and configured evidence never expose target visit metadata", () => {
  for (const evidence of ["context", "configured"]) {
    const match = extended({
      evidence,
      visits: [action],
      visits_limited: true,
      shared_context: true,
    });
    for (const key of ["visit", "visits", "visitsLimited", "sharedContext"])
      assert.ok(!(key in match));
  }
});
