import assert from "node:assert/strict";
import test from "node:test";

import { parse } from "yaml";

import { sourceOf } from "../../../../src/editor/blueprints/make/source.ts";
import { emptyHome, make, readSource } from "./making.ts";

const hall = `alias: Hall light
description: Turns on the light
triggers:
  - trigger: state
    entity_id: binary_sensor.hall # above the door
    to: "on"
actions:
  - action: light.turn_on
    target:
      entity_id: [light.hall, light.stairs]
  # And off again
  - delay: "00:05:00"
  - action: light.turn_off
    target:
      entity_id: light.hall
`;

test("makes one input of what is used more than once, and keeps the comments", () => {
  assert.equal(
    make(hall).text,
    `blueprint:
  name: Hall
  description: Turns on the light
  domain: automation
  input:
    binary_sensor:
      name: Binary sensor
      selector:
        entity:
          filter:
            - domain: binary_sensor
    light:
      name: Light
      selector:
        entity:
          filter:
            - domain: light
    light_2:
      name: Light 2
      selector:
        entity:
          filter:
            - domain: light
    delay:
      name: Delay
      selector:
        duration:
      default: "00:05:00"

triggers:
  - trigger: state
    entity_id: !input binary_sensor # above the door
    to: "on"
actions:
  - action: light.turn_on
    target:
      entity_id: [!input light, !input light_2]
  # And off again
  - delay: !input delay
  - action: light.turn_off
    target:
      entity_id: !input light
`,
  );
});

test("leaves what is not ticked the way it is", () => {
  const { body, made } = make(hall, {
    tick: ({ value }) => value === "light.hall",
  });
  assert.match(body, /entity_id: binary_sensor\.hall # above/);
  assert.match(body, /\[!input light, light\.stairs\]/);
  assert.match(body, /delay: "00:05:00"/);
  assert.deepEqual(made.values, { light: "light.hall" });
});

test("gives a template in the run a variable", () => {
  const { body, left } = make(`alias: Hall
triggers: []
actions:
  - action: test.do
    data:
      message: "{{ states('light.hall') }} and {{ is_state('light.hall', 'on') }}"
`);
  assert.equal(
    body,
    `variables:
  light: !input light
triggers: []
actions:
  - action: test.do
    data:
      message: "{{ states(light) }} and {{ is_state(light, 'on') }}"
`,
  );
  assert.deepEqual(left, []);
});

test("gives a template in a trigger a variable of the triggers, once", () => {
  const { body } = make(`alias: Hall
triggers:
  - trigger: template
    value_template: "{{ is_state('light.hall', 'on') }}"
actions:
  - condition: template
    value_template: "{{ is_state('light.hall', 'on') }}"
`);
  assert.match(body, /^trigger_variables:\n {2}light: !input light\ntriggers:/);
  assert.equal(body.match(/is_state\(light, 'on'\)/g)?.length, 2);
  assert.doesNotMatch(body, /^variables:/m);
});

test("puts its variables before those that can use them", () => {
  const block = make(`alias: Hall
variables:
  # What it is now
  now_on: "{{ is_state('light.hall', 'on') }}"
actions: []
triggers: []
`);
  assert.match(
    block.body,
    /^variables:\n {2}light: !input light\n {2}# What it is now\n {2}now_on: "\{\{ is_state\(light, 'on'\) \}\}"/,
  );
  const flow = make(`alias: Hall
variables: {now_on: "{{ is_state('light.hall', 'on') }}"}
actions: []
triggers: []
`);
  assert.match(flow.body, /^variables: \{light: !input light, now_on: /);
});

test("does not take a name that means something already", () => {
  const { inputs, body } = make(`alias: Hall
variables: {light: 1}
triggers: []
actions:
  - repeat:
      for_each: [1]
      sequence:
        - action: test.do
          response_variable: sensor
          data:
            a: "{{ states('light.hall') ~ light ~ sensor }}"
            b: "{{ states('sensor.hall') }}"
`);
  assert.deepEqual(
    inputs.map(({ id }) => id),
    ["light_2", "sensor_2"],
  );
  assert.match(body, /states\(light_2\) ~ light ~ sensor/);
});

test("leaves a place without variables, and says so", () => {
  const { body, left } = make(`alias: Hall
triggers:
  - trigger: state
    entity_id: light.hall
    enabled: "{{ is_state('light.hall', 'on') }}"
    variables:
      was_on: "{{ is_state('light.hall', 'on') }}"
actions:
  - action: test.do
    enabled: "{{ is_state('light.hall', 'on') }}"
`);
  assert.match(body, /enabled: "\{\{ is_state\(light, 'on'\) \}\}"\n {4}vari/);
  assert.deepEqual(left, [
    [`was_on: "{{ is_state('light.hall', 'on') }}"`, "no_variables"],
    [`enabled: "{{ is_state('light.hall', 'on') }}"`, "no_variables"],
  ]);
});

test("leaves what it is not sure about, with the line it is on", () => {
  const { text, left, made } = make(`alias: Hall
description: About light.hall
triggers: []
actions:
  # light.hall is the big one
  - action: light.turn_on
    alias: Turn on light.hall
    target:
      entity_id: light.hall
    data:
      a: "{{ states.light.hall.state }}"
      b: "{{ states('group.all, light.hall') }}"
      c: the light.hall
      d: "{{ light.hall"
      e: light.hallway
  - action: scene.create
    data:
      entities:
        light.hall: "on"
`);
  assert.deepEqual(left, [
    ["description: About light.hall", "text"],
    ["# light.hall is the big one", "comment"],
    ["alias: Turn on light.hall", "text"],
    [`a: "{{ states.light.hall.state }}"`, "dotted"],
    [`b: "{{ states('group.all, light.hall') }}"`, "part"],
    ["c: the light.hall", "part"],
    [`d: "{{ light.hall"`, "unreadable"],
    [`light.hall: "on"`, "key"],
  ]);
  // Whoever changes those lines by hand has a variable for it.
  assert.match(text, /^variables:\n {2}light_2: !input light_2$/m);
  assert.deepEqual(
    made.left.filter(({ variable }) => variable).map(({ why }) => why),
    ["dotted", "part", "unreadable"],
  );
});

test("reads a template the way Home Assistant writes it in a file", () => {
  const { body, left } = make(
    `alias: Hall
triggers: []
actions:
- action: test.do
  data:
    message: "{% if is_state('light.hall',\\
      \\ 'on') %}\\n  On\\n{% endif %}"
    other: 'It''s {{ states(''light.hall'') }}'
    short: {it: "{{ states(\\"light.hall\\") }}"}
`,
    { inFile: true },
  );
  assert.match(
    body,
    / message: \|-\n {6}\{% if is_state\(light, 'on'\) %\}\n {8}On\n {6}\{% endif %\}\n/,
  );
  assert.match(body, / other: \|-\n {6}It's \{\{ states\(light\) \}\}\n/);
  assert.deepEqual(left, [
    [`short: {it: "{{ states(\\"light.hall\\") }}"}`, "unreadable"],
  ]);
});

test("gives a password no default, and a secret of a file an input", () => {
  const { text, body, made } = make(
    `alias: Hall
triggers: []
actions:
  - action: test.do
    data:
      code: !secret alarm_code
      api_key: abc
`,
    { inFile: true },
  );
  const { input } = (
    parse(text, { logLevel: "silent" }) as {
      blueprint: { input: Record<string, unknown> };
    }
  ).blueprint;
  const selector = { text: { type: "password" } };
  assert.deepEqual(input, {
    code: { name: "Code", selector },
    api_key: { name: "Api key", selector },
  });
  assert.match(body, /code: !input code\n {6}api_key: !input api_key/);
  assert.deepEqual(made.values, { code: "!secret alarm_code", api_key: "abc" });
});

test("offers values with a selector and what they are now", () => {
  const { text } = make(
    `alias: Hall
triggers:
  - trigger: numeric_state
    entity_id: sensor.hall
    above: 21.5
    for: {minutes: 5}
  - trigger: time
    at: 10:30:00
actions:
  - action: light.turn_on
    target: {area_id: hall}
    data:
      brightness_pct: 50
      transition: 2
  - action: climate.set_temperature
    data: {target_temp_high: 24, target_temp_low: 18}
`,
    {
      // In a file, a time without quotes is a number. A draft has text.
      home: {
        ...emptyHome,
        has: (_, id) => id === "sensor.hall",
        deviceClass: () => "temperature",
        unit: () => "°C",
      },
    },
  );
  const { blueprint } = parse(text, { logLevel: "silent" }) as {
    blueprint: {
      input: Record<string, { selector: unknown; default?: unknown }>;
    };
  };
  const found = Object.entries(blueprint.input).map(([id, input]) => [
    id,
    input.selector,
    input.default,
  ]);
  const box = { mode: "box", step: "any" };
  assert.deepEqual(found, [
    [
      "temperature_sensor",
      {
        entity: {
          filter: [{ domain: "sensor", device_class: "temperature" }],
        },
      },
      undefined,
    ],
    [
      "temperature_above",
      { number: { ...box, unit_of_measurement: "°C" } },
      21.5,
    ],
    ["duration", { duration: null }, { minutes: 5 }],
    ["time", { time: null }, "10:30:00"],
    ["area", { area: null }, undefined],
    [
      "brightness",
      { number: { min: 0, max: 100, unit_of_measurement: "%" } },
      50,
    ],
    [
      "transition",
      { number: { min: 0, ...box, unit_of_measurement: "seconds" } },
      2,
    ],
    ["highest_temperature", { number: box }, 24],
    ["lowest_temperature", { number: box }, 18],
  ]);
});

test("moves the name and the description to the top, and leaves the ID out", () => {
  const { text, made, source } = make(
    `# The first
id: "17"
alias: Hall # mine
description: >
  Two
  lines
triggers: []
actions:
  - action: test.do
    target: {entity_id: light.hall}
`,
    { inFile: true },
  );
  assert.doesNotMatch(text, /17/);
  assert.match(
    text,
    /^blueprint:\n {2}name: Hall\n {2}description: Two lines\n/,
  );
  assert.match(text, /\n\n# The first\n# mine\ntriggers: \[\]/);
  const lineOf = (words: string) => made.lineOf(source.text.indexOf(words));
  assert.equal(lineOf("Hall"), 2);
  assert.equal(lineOf("Two"), 3);
  assert.equal(text.split("\n")[lineOf("test.do") - 1], "  - action: test.do");
});

test("leaves out an ID that is the entity of an input", () => {
  const { text } = make(
    `id: light.office
triggers: []
actions:
  - action: light.turn_on
    target:
      entity_id: light.office
`,
    { inFile: true },
  );
  assert.match(text, /\n\ntriggers: \[\]\n/);
  assert.match(text, /entity_id: !input light\n$/);
});

test("keeps the fields of a script, and its own variables", () => {
  const { body } = make(
    `alias: Say it
fields:
  message: {name: Message, default: light.hall}
sequence:
  - action: notify.send_message
    target: {entity_id: notify.phone}
    data: {message: "{{ message }} {{ states('sensor.hall') }}"}
`,
    { kind: "script" },
  );
  assert.match(
    body,
    /^variables:\n {2}sensor: !input sensor\nfields:\n {2}mes/,
  );
  assert.match(body, /"\{\{ message \}\} \{\{ states\(sensor\) \}\}"/);
});

test("reads other ways to write YAML", () => {
  const flow = make(
    '{"alias": "Hall", "triggers": [], "actions": [{"action": "a.b", "target": {"entity_id": "light.hall"}}]}',
  );
  assert.match(flow.body, /entity_id: !input light/);

  const windows = make(hall.replaceAll("\n", "\r\n"));
  assert.equal(windows.text, make(hall).text);

  // A draft has text here, and a file would have a yes.
  const quoted = make(hall.replace('"on"', "on"));
  assert.match(quoted.body, /to: "on"/);
});

test("says why it cannot make a blueprint of something", () => {
  function problem(text: string, inFile = true) {
    const source = sourceOf("automation", text, inFile);
    return "problem" in source ? source.problem : undefined;
  }
  const rest = "\ntriggers: []\nactions: []\n";
  assert.match(problem("use_blueprint: {path: a/b.yaml}")!, /already/);
  assert.match(problem("alias: Hall\ntriggers: []\n")!, /does nothing yet/);
  assert.match(problem("alias: &name Hall" + rest)!, /anchors/);
  assert.match(problem("a: {<<: {b: 1}}" + rest)!, /anchors/);
  assert.match(problem("a: !include b.yaml" + rest)!, /uses !include/);
  assert.match(problem("a: !input b" + rest)!, /uses !input/);
  assert.match(problem("a: 2026-01-01" + rest)!, /a date without quotes/);
  assert.match(problem("a: [" + rest)!, /cannot read/);
  assert.match(problem("- a")!, /cannot read/);
  assert.equal(problem("a: 1" + rest), undefined);
});

test("does not see a time of a file that is a number for Home Assistant", () => {
  const text = "triggers: [{trigger: time, at: 10:30:00}]\nactions: []\n";
  const { config } = readSource(text, { inFile: true });
  assert.deepEqual(config.triggers, [{ trigger: "time", at: 37800 }]);
});
