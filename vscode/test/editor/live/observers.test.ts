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
  - {trigger: state, entity_id: light.b, for: "{{ duration }}"}
  - {trigger: state, platform: webhook, entity_id: light.a}
  - {trigger: state, entity_id: light.a, to: "{{ states('sensor.a') }}"}
conditions:
  - {condition: numeric_state, entity_id: sensor.a, below: 1, value_template: "{{ state.state }}"}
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

const state = "{condition: state, entity_id: light.hall, state: 'on'}";
const preview = `{action: light.turn_on, data: {brightness_pct: "${template}"}}`;

test("nested script and automation branches observe only leaf conditions and safe templates", () => {
  for (const section of ["actions", "sequence"]) {
    const text = `${section}:
  - if:
      - condition: and
        conditions:
          - or:
              - not: ${state}
    then:
      - choose:
          - conditions: ${state}
            sequence:
              - repeat:
                  while: ${state}
                  sequence:
                    - parallel:
                        - sequence:
                            - ${preview}
                        - ${state}
        default: ${preview}
    else:
      - repeat:
          sequence: ${preview}
          until: ${state}`;
    const result = observers(text);
    assert.deepEqual(
      result.map(({ line, kind }) => [line, kind]),
      [
        [5, "condition"],
        [8, "condition"],
        [11, "condition"],
        [15, "template"],
        [16, "condition"],
        [17, "template"],
        [20, "template"],
        [21, "condition"],
      ],
    );
    for (const { templateRange } of result)
      if (templateRange)
        assert.equal(text.slice(...templateRange), '"' + template + '"');
  }
});

test("disabled ancestors, wait triggers and lookalike service data stay inert", () => {
  assert.deepEqual(
    observers(`conditions:
  - enabled: false
    condition: or
    conditions: ${state}
actions:
  - enabled: false
    if: ${state}
    then: ${preview}
    else: ${preview}
  - enabled: "{{ enabled }}"
    parallel: ${preview}
  - choose:
      - enabled: false
        conditions: ${state}
        sequence: ${preview}
  - wait_for_trigger:
      - trigger: state
        entity_id: light.hall
  - variables:
      sequence: ${preview}
  - action: script.run
    data:
      if: ${state}
      sequence: ${preview}
      then: ${preview}`),
    [],
  );
});

test("nested logical groups share the subscription limit with action previews", () => {
  const text = `conditions:
  - and:
${("      - " + state + "\n").repeat(23)}actions:
  - parallel: [${preview}, ${preview}]`;
  const result = observers(text);
  assert.equal(result.length, 24);
  assert.equal(result.at(-1)?.kind, "template");
});

test("watch individual triggers in a single sublist, not the surrounding group", () => {
  const sources = observers(`triggers:
  - triggers:
      - trigger: time
        at: "06:00"
      - platform: state
        entity_id: light.hall
      - trigger: webhook
        webhook_id: private
  - triggers: {trigger: sun, event: sunrise}
  - triggers: [{trigger: time, at: "17:00"}]
    alias: Invalid group
  - triggers: [{triggers: [{trigger: time, at: "19:00"}]}]
  - triggers: [{trigger: time, at: "20:00", enabled: false}]
  - trigger: time_pattern
    minutes: "/15"`);
  assert.deepEqual(
    sources.map(({ line, endLine, fields }) => [line, endLine, fields.trigger]),
    [
      [2, 3, { trigger: "time", at: "06:00" }],
      [4, 5, { trigger: "state", entity_id: "light.hall" }],
      [8, 8, { trigger: "sun", event: "sunrise" }],
      [13, 14, { trigger: "time_pattern", minutes: "/15" }],
    ],
  );
});

test("bare parallel lists keep live reads in branch order and skip unsafe steps", () => {
  for (const section of ["actions", "sequence"]) {
    const text = `${section}:
  - parallel:
      - ${state}
      - - ${preview}
        - enabled: false
          sequence: ${preview}
        - wait_for_trigger: [{trigger: state, entity_id: light.hall}]
        - if: ${state}
          then: ${preview}
      - sequence: ${state}
  - enabled: false
    parallel: [[${preview}]]
  - action: script.run
    data:
      parallel: [[${state}]]
  - parallel: &branches [[${preview}]]
  - parallel: [&branch [${state}]]
  - sequence: [[${preview}]]`;
    assert.deepEqual(
      observers(text).map(({ line, kind }) => [line, kind]),
      [
        [2, "condition"],
        [3, "template"],
        [7, "condition"],
        [8, "template"],
        [9, "condition"],
      ],
    );
  }
});

test("explain shorthand condition templates locally at their original lines", () => {
  const text = `conditions:
  - "{{ trigger.id == 'private' }}"
  - and:
      - >-
        {% set ready = true %}
        {{ ready }}
actions:
  - if: "{{ ready }}"
    then:
      - condition: "{{ trigger }}"
  - choose:
      - conditions: "{{ ready }}"
        sequence: []
  - repeat:
      while: "{{ ready }}"
      sequence: []`;
  const lines: number[][] = [];
  assert.deepEqual(
    observers(text, ({ line, endLine }, reason) => {
      lines.push([line, endLine]);
      assert.match(reason, /recorded run/);
      assert.doesNotMatch(reason, /private|ready|trigger/);
    }),
    [],
  );
  assert.deepEqual(lines, [
    [1, 1],
    [3, 5],
    [7, 7],
    [9, 9],
    [11, 11],
    [14, 14],
  ]);
});

test("ignore indirect, disabled and unrelated condition lookalikes", () => {
  const text = `conditions:
  - &example "{{ ready }}"
  - *example
  - !!str "{{ ready }}"
  - plain
  - enabled: false
    or: ["{{ ready }}"]
actions:
  - condition: "{{ ready }}"
    enabled: false
  - enabled: false
    if: "{{ ready }}"
    then: []
  - action: script.run
    data:
      condition: "{{ ready }}"
  - variables:
      if: "{{ ready }}"
  - "{{ ready }}"`;
  assert.deepEqual(
    observers(text, () => assert.fail()),
    [],
  );
});

test("preview bounded state expressions in template triggers, conditions and actions", () => {
  const values = [
    "{{ states('sensor.lux') | float(0) < 20 }}",
    "{{ has_value('sensor.lux') and not is_state('light.hall', 'on') }}",
    "{{ state_attr('light.hall', 'brightness') | int(0) > 40 }}",
    "{{ (states('sensor.lux') | float(0) + 2) | round(1) }}",
  ];
  const yaml = `triggers:
  - trigger: template
    value_template: "${values[0]}"
conditions:
  - condition: template
    value_template: "${values[1]}"
  - "${values[2]}"
actions:
  - action: light.turn_on
    data:
      brightness: >-
        ${values[3]}`;
  const result = observers(yaml);
  assert.deepEqual(
    result.map((o) => o.fields.template),
    values,
  );
  for (const o of result) {
    assert.equal(o.type, "render_template");
    assert.ok(
      yaml.slice(...o.templateRange!).includes(String(o.fields.template)),
    );
  }
});

test("automatic renders exclude dynamic calls, run context and unbounded expressions", () => {
  for (const expr of [
    "states(trigger.entity_id)",
    "states('sensor.a') | custom",
    "states('sensor.a') + secret",
    "states('sensor.a') if trigger else 0",
    "states('sensor.a') }} {{ arbitrary()",
    "states('sensor.a').lower()",
    "state_attr('light.a', attr)",
    "states('sensor.a') ** 10",
    Array(9).fill("states('sensor.a')").join(" + "),
  ]) {
    assert.deepEqual(
      observers(`sequence:
  - action: notify.send_message
    data:
      message: "{{ ${expr} }}"`),
      [],
      expr,
    );
  }
});
