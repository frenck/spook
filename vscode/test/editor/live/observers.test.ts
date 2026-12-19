import assert from "node:assert/strict";
import test from "node:test";
import { observers } from "../../../src/editor/live/observers.ts";

const template =
  "{{ 100 if is_state('input_boolean.sleep_mode', 'on') else 80 }}";
const hallway = `alias: Hallway lighting
triggers:
  - trigger: state
    id: motion
    alias: Motion detected
    entity_id: binary_sensor.hallway_motion
    from: "off"
    to: "on"
conditions:
  - condition: numeric_state
    entity_id: sensor.hallway_illuminance
    below: 30
actions:
  - action: light.turn_on
    target:
      entity_id: light.hallway
    data:
      brightness_pct: "${template}"`;

test("the hallway draft observes states and previews a value without issuing an action", () => {
  assert.deepEqual(observers(hallway), [
    {
      kind: "trigger",
      line: 2,
      endLine: 7,
      type: "subscribe_trigger",
      fields: {
        trigger: {
          trigger: "state",
          entity_id: "binary_sensor.hallway_motion",
          from: "off",
          to: "on",
        },
      },
    },
    {
      kind: "condition",
      line: 9,
      endLine: 11,
      type: "subscribe_condition",
      fields: {
        condition: {
          condition: "numeric_state",
          entity_id: "sensor.hallway_illuminance",
          below: 30,
        },
      },
    },
    {
      kind: "template",
      line: 17,
      templateRange: [hallway.indexOf('"{{'), hallway.length],
      endLine: 17,
      type: "render_template",
      fields: { template, strict: true, report_errors: true, timeout: 1 },
    },
  ]);
});

test("singular sections, comments, lists of entities and multiline values keep their source lines", () => {
  const text = `trigger:
  platform: state
  entity_id: [binary_sensor.a, binary_sensor.b]
condition:
  # enabled
  - condition: state
    entity_id: input_boolean.home
    state: "on"
action:
  service: notify.send_message
  data:
    message: >-
      {{ states('sensor.room') }}`;
  const result = observers(text.replaceAll("\n", "\r\n"));
  assert.deepEqual(
    result.map((x) => x.line),
    [1, 5, 11],
  );
  assert.deepEqual(result[0].fields.trigger, {
    trigger: "state",
    entity_id: ["binary_sensor.a", "binary_sensor.b"],
  });
});

test("invalid drafts, duplicate keys and blueprints have no live markers", () => {
  for (const suffix of [
    "bad: [",
    "alias: again",
    "use_blueprint: {}",
    "bad: !secret value",
  ]) {
    assert.deepEqual(observers(hallway + "\n" + suffix), []);
  }
});

test("never attach unsupported triggers or approximate more complex conditions", () => {
  assert.deepEqual(
    observers(`triggers:
  - {trigger: webhook, webhook_id: example}
  - {trigger: state, entity_id: light.a, enabled: false}
  - {trigger: state, entity_id: light.b, for: "00:05:00"}
  - {trigger: state, platform: webhook, entity_id: light.a}
  - {trigger: state, entity_id: light.a, to: "{{ states('sensor.a') }}"}
conditions:
  - {condition: numeric_state, entity_id: sensor.a, below: 1, attribute: voltage}
  - {condition: state, entity_id: light.a, state: on, enabled: false}
  - {condition: numeric_state, entity_id: sensor.a, above: .inf}
  - {condition: numeric_state, entity_id: sensor.a}
actions:
  - action: light.turn_on
    data:
      brightness: "{{ arbitrary() }}"
      test: "{{ states('sensor.a') }}{{ arbitrary() }}"
      other: "{% for n in range(10) %}test{% endfor %}"`),
    [],
  );
});

test("cap all subscriptions together", () => {
  const text =
    "conditions:\n" +
    "  - {condition: state, entity_id: light.a, state: on}\n".repeat(30);
  assert.equal(observers(text).length, 24);
});

test("a script previews safe action templates at their original offsets", () => {
  const script = `alias: Hallway
sequence:
  - action: light.turn_on
    data:
      brightness_pct: "${template}"
      unsupported: "{{ arbitrary() }}"`;
  const start = script.indexOf('"{{');
  assert.deepEqual(observers(script), [
    {
      kind: "template",
      line: 4,
      endLine: 4,
      templateRange: [start, start + template.length + 2],
      type: "render_template",
      fields: { template, strict: true, report_errors: true, timeout: 1 },
    },
  ]);
  for (const key of ["action", "actions"])
    assert.deepEqual(observers(`${key}: []\n${script}`), []);
});
