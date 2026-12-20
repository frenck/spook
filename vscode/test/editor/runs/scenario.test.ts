import assert from "node:assert/strict";
import test from "node:test";
import { parse } from "yaml";
import {
  scenarioOptions,
  scenarioYaml,
} from "../../../src/editor/runs/scenario.ts";
import type { Recording } from "../../../src/editor/runs/trace-viewer.ts";

function recording(text: string, paths = ["trigger/0", "action/0"]): Recording {
  return {
    domain: "automation",
    id: "automation.porch",
    key: "private_key",
    home: "private_home",
    source: {} as Recording["source"],
    run: { id: "private_run", start: 0, outcome: "finished", failed: false },
    steps: paths.map((path, time) => ({
      path,
      time,
      detail: "private_detail",
      outcome: "finished",
      failed: false,
    })),
    inputs: new Map([["trigger.entity_id", "sensor.private_input"]]),
    labels: new Map([["action/0", "private_label"]]),
    ranges: new Map(),
    text,
  };
}

const source = `alias: private_name
triggers:
  - trigger: event
    id: arrival
    event_type: private_event
    event_data: {code: private_payload}
variables: {pin: private_pin}
actions:
  - action: light.turn_on
    target: {entity_id: light.private_target}
    data: {message: private_message}
  - service: light.turn_on
  - action: "{{ private_action }}"
  - action: light.toggle
    service: light.turn_off
  - choose:
      - conditions: []
        sequence: [{action: notify.private_nested}]
  - service: switch.turn_off
`;

test("only the chosen literal action and identifiers enter a scenario", () => {
  const trace = recording(source);
  assert.deepEqual(scenarioOptions(trace), {
    trigger: "arrival",
    implicit: false,
    actions: ["light.turn_on", "notify.private_nested", "switch.turn_off"],
  });
  const draft = scenarioYaml(trace, "light.turn_on");
  assert.ok(draft);
  assert.doesNotMatch(draft, /private_|switch\.turn_off|positional/);
  assert.deepEqual(parse(draft, { version: "1.1" }), {
    name: "Check automation.porch",
    automation: "automation.porch",
    given: {},
    when: { trigger: "arrival" },
    then: [{ action: "light.turn_on" }],
  });
});

test("implicit IDs count disabled and grouped triggers and remain strings", () => {
  const trace = recording(
    `triggers:
  - trigger: sun
    enabled: false
  - triggers:
      - {trigger: state, id: named}
      - {trigger: event}
actions: []`,
    ["trigger/2"],
  );
  assert.deepEqual(scenarioOptions(trace), {
    trigger: "2",
    implicit: true,
    actions: [],
  });
  const draft = scenarioYaml(trace, null);
  assert.ok(draft);
  assert.match(draft, /positional/);
  const scenario = parse(draft, { version: "1.1" });
  assert.deepEqual(scenario.when, { trigger: "2" });
  assert.deepEqual(scenario.then, [{ no_actions: true }]);
});

test("legacy trigger IDs on and yes survive YAML 1.1 parsing", () => {
  for (const id of ["on", "yes"]) {
    const trace = recording(
      `trigger: {platform: state, id: '${id}'}\naction: {service: light.turn_on}`,
    );
    const draft = scenarioYaml(trace, "light.turn_on");
    assert.ok(draft);
    assert.deepEqual(parse(draft, { version: "1.1" }).when, { trigger: id });
  }
});

test("a stale action choice cannot turn into a different expectation", () => {
  const trace = recording(source);
  assert.ok(scenarioOptions(trace)?.actions.includes("light.turn_on"));
  trace.text = source.replaceAll("light.turn_on", "light.turn_off");
  assert.equal(scenarioYaml(trace, "light.turn_on"), undefined);
  assert.equal(scenarioYaml(trace, "notify.unknown"), undefined);
});

test("ambiguous, disabled or unsafe trigger IDs cannot seed a scenario", () => {
  for (const triggers of [
    "[{trigger: state, id: same}, {trigger: event, id: same}]",
    "[{trigger: state}, {trigger: event, id: '0'}]",
    "{trigger: state, enabled: 'off'}",
    "{trigger: state, id: '{{ variable }}'}",
    "{trigger: state, id: 'private value'}",
    "{trigger: state, id: !secret private_id}",
    "[",
  ]) {
    const trace = recording("triggers: " + triggers);
    assert.equal(scenarioOptions(trace), undefined, triggers);
    assert.equal(scenarioYaml(trace, null), undefined, triggers);
  }
});

test("only one unambiguous automation trigger visit can seed a scenario", () => {
  for (const paths of [
    ["action/0"],
    ["trigger/0", "trigger/0"],
    ["trigger/0/1"],
    ["trigger/00"],
    ["trigger/1"],
  ])
    assert.equal(scenarioOptions(recording(source, paths)), undefined);
  const trace = recording(source);
  assert.equal(scenarioOptions({ ...trace, domain: "script" }), undefined);
  assert.equal(
    scenarioOptions({ ...trace, id: "automation.bad id" }),
    undefined,
  );
});
