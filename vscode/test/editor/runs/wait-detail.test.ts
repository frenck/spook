import assert from "node:assert/strict";
import test from "node:test";

import { waitDetail } from "../../../src/editor/runs/wait-detail.ts";

test("both kinds of timeout differ from a template already true at zero", () => {
  const wait = { completed: false, remaining: 0 };
  assert.equal(waitDetail({ wait }), "Wait timed out");
  assert.equal(waitDetail({ wait, timeout: true }), "Wait timed out");
  assert.equal(
    waitDetail({ wait: { completed: true, remaining: 0 } }),
    "Wait completed · 0 ms remaining",
  );
});

test("show only the recorded status and remaining seconds, never trigger data", () => {
  const trigger = { id: "private", payload: "sensitive data" };
  for (const [completed, remaining, label] of [
    [true, null, "Wait completed"],
    [false, null, "Waiting when recorded"],
    [true, 0.25, "Wait completed · 250 ms remaining"],
    [true, 1.52, "Wait completed · 1.52 s remaining"],
    [false, 62, "Waiting when recorded · 1 min 2 s remaining"],
    [true, 3600, "Wait completed · 1 h remaining"],
  ] as const)
    assert.equal(
      waitDetail({
        wait: { completed, remaining, trigger: completed ? trigger : null },
      }),
      label,
    );
});

test("skip malformed and contradictory wait evidence", () => {
  for (const result of [
    null,
    [],
    { timeout: true },
    { wait: [] },
    { wait: { remaining: 0 } },
    { wait: { completed: "true", remaining: 2 } },
    { wait: { completed: true, remaining: 0 }, timeout: true },
    { wait: { completed: false, remaining: 5 }, timeout: true },
    { wait: { completed: false, remaining: "0" } },
    { wait: { completed: false, remaining: -1 } },
    { wait: { completed: false, remaining: Infinity } },
  ])
    assert.equal(waitDetail(result), undefined);
});
