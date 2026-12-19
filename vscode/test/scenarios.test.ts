import assert from "node:assert/strict";
import test from "node:test";
import type { Remote } from "../src/connection/session.ts";
import {
  listScenarios,
  runScenario,
  scenarios,
  type Scenario,
} from "../src/editor/scenarios.ts";
import { triggerFingerprints } from "../src/editor/scenario-trigger.ts";

const example: Scenario = {
  id: "a".repeat(32),
  revision: "b".repeat(32),
  name: "Stay quiet",
  assume: { "sensor.lux": "80" },
  expect: { no_actions: true },
};
function remote(
  request: (type: string, fields: Record<string, unknown>) => unknown,
) {
  return {
    client: { result: { capabilities: ["dry.scenarios"] }, request },
  } as unknown as Remote;
}

test("resolve the saved trigger in the current draft and send only explicit inputs", async () => {
  const motion = { trigger: "state", entity_id: "binary_sensor.hall" };
  const trigger = (await triggerFingerprints({ triggers: [motion] })).get(0)!;
  const scenario = { ...example, trigger };
  const config = { triggers: [{ trigger: "event" }, motion] };
  let count = 0;
  const home = remote((type, fields) => {
    count++;
    assert.equal(type, "spook/editor/dry_run");
    assert.deepEqual(fields, {
      entity_id: "automation.hall",
      config,
      expect: example.expect,
      assume: example.assume,
      trigger: { index: 1 },
    });
    return { expectation: { status: "passed", message: "No calls." } };
  });
  assert.equal(
    (await runScenario(home, "automation", "automation.hall", config, scenario))
      .status,
    "passed",
  );
  await assert.rejects(
    runScenario(
      home,
      "automation",
      "automation.hall",
      { triggers: [motion, motion] },
      scenario,
    ),
    /ambiguous/,
  );
  assert.equal(count, 1);
});

test("reject malformed scenarios, wrong domain and duplicate identities", async () => {
  for (const item of [
    { ...example, id: "" },
    { ...example, assume: { invalid: 1 } },
    { ...example, expect: { no_actions: false } },
    { ...example, trigger: "c".repeat(64) },
  ]) {
    await assert.rejects(
      listScenarios(
        remote(() => ({ scenarios: [item] })),
        "script",
        "hall",
      ),
    );
  }
  await assert.rejects(
    listScenarios(
      remote(() => ({ scenarios: [example, example] })),
      "script",
      "hall",
    ),
  );
});

test("writes carry the saved revision and surface concurrent changes", async () => {
  const home = remote((type, fields) => {
    assert.equal(type, "spook/editor/scenarios");
    assert.deepEqual(fields, {
      operation: "delete",
      domain: "script",
      item_id: "hall",
      scenario_id: example.id,
      revision: example.revision,
    });
    throw Object.assign(new Error(), { code: "conflict" });
  });
  await assert.rejects(
    scenarios(home, "script", "hall", {
      operation: "delete",
      scenario_id: example.id,
      revision: example.revision,
    }),
    /changed/,
  );
});
