import assert from "node:assert/strict";
import test from "node:test";

import { inputDiff } from "../../../src/editor/runs/input-diff.ts";
import { recordedInputs } from "../../../src/editor/runs/recorded-inputs.ts";

const timestamp = "2026-12-19T13:00:00Z";
const time = Date.parse(timestamp);
const number = { selector: { number: {} } };
const config = {
  fields: {
    level: number,
    enabled: { selector: { boolean: {} } },
    secret_code: number,
    account_number: number,
    home_lat: number,
    hidden: { selector: { text: {} } },
    wrong: number,
    untyped: {},
    untrusted: { selector: { number: {}, text: {} } },
  },
};
function trace(path: string, changed_variables: unknown) {
  return { trace: { [path]: [{ path, timestamp, changed_variables }] } };
}

test("only typed scalar fields at the first script visit are eligible", () => {
  const path = "sequence/0";
  const raw = trace(path, {
    level: 0,
    enabled: false,
    secret_code: 734,
    home_lat: 49,
    account_number: 345,
    hidden: "private",
    wrong: "37",
    untyped: 5,
    untrusted: 6,
    undeclared: 10,
  });
  assert.deepEqual(
    recordedInputs(raw, "script", config, { path, time }),
    new Map<string, number | boolean | null>([
      ["field.hidden", null],
      ["field.wrong", null],
      ["field.untyped", null],
      ["field.untrusted", null],
      ["field.level", 0],
      ["field.enabled", false],
    ]),
  );
  assert.equal(recordedInputs(raw, "script", {}, { path, time }), undefined);
});

test("omit late, ambiguous or mismatched visits instead of inferring the original values", () => {
  for (const path of [
    "sequence/1",
    "sequence/0/parallel/0/sequence/0",
    "trigger/0",
  ])
    assert.equal(
      recordedInputs(trace(path, { level: 12 }), "script", config, {
        path,
        time,
      }),
      undefined,
    );
  const path = "sequence/0";
  const raw = trace(path, { level: 12 });
  assert.equal(
    recordedInputs(raw, "script", config, { path, time: time + 1 }),
    undefined,
  );
  raw.trace[path].push(raw.trace[path][0]);
  assert.equal(
    recordedInputs(raw, "script", config, { path, time }),
    undefined,
  );
});

test("an automation exposes the triggering entity and platform without payloads or state", () => {
  const path = "trigger/2";
  const value = trace(path, {
    trigger: {
      platform: "state",
      entity_id: "sensor.weather",
      idx: "2",
      id: "private",
      event: { payload: "private" },
      to_state: { state: "private" },
    },
    level: 37,
  });
  assert.deepEqual(
    recordedInputs(value, "automation", config, { path, time }),
    new Map([
      ["trigger.platform", "state"],
      ["trigger.idx", "2"],
      ["trigger.entity_id", "sensor.weather"],
    ]),
  );
  assert.equal(
    recordedInputs(trace(path, {}), "automation", config, { path, time }),
    undefined,
  );
});

test("suppressed values are never presented as absent", () => {
  const path = "sequence/0";
  const inputs = (level: unknown) =>
    recordedInputs(trace(path, { level }), "script", config, { path, time });
  assert.deepEqual(inputDiff(inputs("private"), inputs(4)), [[], []]);
});
