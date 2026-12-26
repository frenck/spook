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
        sleeping: true,
        alarm_pin: 1234,
        lux: 12,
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
  assert.deepEqual(changes?.slice(1, 3), [
    { label: "sleeping", description: "true" },
    { label: "lux", description: "12" },
  ]);
  assert.doesNotMatch(text, /alarm_pin|1234/);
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

test("collection inspection hides sensitive branches, arbitrary keys and trigger payloads", () => {
  const path = "action/0";
  const value = run({
    [path]: [
      visit(path, first, {
        trigger: { event: { level: 731 } },
        response: {
          privatePerson: {
            level: 23,
            secret_code: { level: 732 },
            note: "private text",
            balance: 733,
          },
          context: { count: 734 },
          payload: { count: 735 },
        },
        samples: [736, "private text", true],
      }),
    ],
  });
  const step = { path, time: Date.parse(first) };
  const flat = stepChanges(value, source, step);
  assert.ok(flat?.every((row) => !row.children));
  const rows = stepChanges(value, source, step, { remaining: 500 });
  assert.ok(rows);
  assert.equal(rows[0].children, undefined);
  assert.deepEqual(rows[1].children, [
    {
      label: "Field 1",
      description: "4 fields",
      children: [
        { label: "level", description: "23" },
        { label: "note", description: "Text hidden" },
        { label: "Field 4", description: "Number hidden" },
      ],
    },
  ]);
  assert.deepEqual(rows[2].children, [
    { label: "[0]", description: "Number hidden" },
    { label: "[1]", description: "Text hidden" },
    { label: "[2]", description: "true" },
  ]);
  assert.doesNotMatch(
    JSON.stringify(rows),
    /private|secret_code|73[1-6]|balance/,
  );
});

test("collection limits apply to depth, width and the shared pause budget", () => {
  const path = "action/0";
  const value = run({
    [path]: [
      visit(path, first, {
        deep: [[[[{ count: 1234 }]]]],
        wide: Array(80).fill(true),
        next: [false, true],
      }),
    ],
  });
  const budget = { remaining: 55 };
  const rows = stepChanges(
    value,
    source,
    { path, time: Date.parse(first) },
    budget,
  );
  assert.ok(rows);
  assert.doesNotMatch(JSON.stringify(rows), /1234/);
  assert.equal(
    rows[0].children?.[0].children?.[0].children?.[0].children?.[0].description,
    "1 field",
  );
  assert.equal(rows[1].children?.length, 50);
  assert.equal(rows[2].children?.length, 1);
  assert.equal(budget.remaining, 0);
});
