import assert from "node:assert/strict";
import test from "node:test";
import { stepChanges } from "../../../src/editor/runs/step-changes.ts";

const first = "2026-01-03T12:00:01.000Z";
const second = "2026-01-03T12:00:01.002Z";
const source = { domain: "automation", key: "42", run: { id: "example" } };

function visit(path: string, timestamp: string, changed_variables: object) {
  return { path, timestamp, changed_variables };
}

function run(trace: unknown) {
  return { domain: "automation", item_id: "42", run_id: "example", trace };
}

test("numeric variables stay visible while passwords and text stay hidden", () => {
  const value = run({
    "action/0": [
      visit("action/0", first, {
        count: 37,
        balance: 784389,
        password: "hunter2",
        note: "private text",
      }),
    ],
  });
  const changes = stepChanges(value, source, {
    path: "action/0",
    time: Date.parse(first),
  });
  const text = JSON.stringify(changes);

  assert.ok(text.includes("37"));
  assert.doesNotMatch(text, /784389/);
  assert.match(text, /Number hidden/);
  assert.ok(!text.includes("hunter2"));
  assert.ok(!text.includes("private text"));
});

test("trigger entity stays visible while the event payload stays hidden", () => {
  const value = run({
    "trigger/0": [
      visit("trigger/0", first, {
        trigger: {
          entity_id: "light.hall",
          event: { payload: "private-event" },
        },
      }),
    ],
  });
  const changes = stepChanges(value, source, {
    path: "trigger/0",
    time: Date.parse(first),
  });
  const text = JSON.stringify(changes);

  assert.ok(text.includes("light.hall"));
  assert.ok(!text.includes("private-event"));
});

test("repeated visits of one step are told apart by their exact timestamp", () => {
  const value = run({
    "action/0": [
      visit("action/0", first, { count: 111 }),
      visit("action/0", second, { count: 222 }),
    ],
  });
  const changes = stepChanges(value, source, {
    path: "action/0",
    time: Date.parse(second),
  });
  const text = JSON.stringify(changes);

  assert.ok(text.includes("222"));
  assert.ok(!text.includes("111"));
});

test("two visits with the same timestamp are ambiguous", () => {
  const value = run({
    "action/0": [
      visit("action/0", first, { count: 1 }),
      visit("action/0", first, { count: 2 }),
    ],
  });

  assert.equal(
    stepChanges(value, source, { path: "action/0", time: Date.parse(first) }),
    undefined,
  );
});

test("a different run is rejected", () => {
  const trace = {
    "action/0": [visit("action/0", first, { count: 37 })],
  };
  const step = { path: "action/0", time: Date.parse(first) };

  for (const value of [
    null,
    { ...run(trace), domain: "script" },
    { ...run(trace), item_id: "other" },
    { ...run(trace), run_id: "other" },
  ]) {
    assert.equal(stepChanges(value, source, step), undefined);
  }
  assert.equal(
    stepChanges(run(trace), { ...source, run: { id: "other" } }, step),
    undefined,
  );
});

test("a nested response shows only its shape and private numeric fields remain hidden", () => {
  const path = "action/0/then/0";
  const config = {
    actions: [
      {
        if: [],
        then: [
          { action: "weather.get_forecasts", response_variable: "forecasts" },
        ],
      },
    ],
  };
  const value = {
    ...run({
      [path]: [
        visit(path, first, {
          forecasts: { "weather.house": { temperature: 23 } },
          alarm_pin: 1234,
          context: {},
          this: {},
        }),
      ],
    }),
    config,
  };
  assert.deepEqual(
    stepChanges(value, source, { path, time: Date.parse(first) }),
    [
      { label: "forecasts", description: "Action response · 1 field" },
      { label: "Hidden variables", description: "1" },
    ],
  );
});
