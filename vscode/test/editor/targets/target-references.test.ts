import assert from "node:assert/strict";
import test from "node:test";

import { sections } from "../../../src/editor/configuration/sections.ts";
import type { DocumentKind } from "../../../src/editor/drafts/draft.ts";
import {
  configurationTargets,
  scanTargets,
  targetReferences,
} from "../../../src/editor/targets/target-references.ts";

function targets(text: string, kind: DocumentKind = "automation") {
  return targetReferences(text, kind).map(({ kind, id, start, end }) => {
    assert.equal(text.slice(start, end), id);
    return kind + ":" + id;
  });
}

test("reference ranges include just the literal ID across nested steps", () => {
  const text = `alias: 👻
triggers:
  - triggers:
      - trigger: state
        entity_id: ["light.hall", light.kitchen]
conditions:
  - or:
      - condition: numeric_state
        entity_id: sensor.lux
        below: input_number.limit
actions:
  - choose:
      - conditions:
          - condition: light.is_on
            target:
              area_id: 'café'
        sequence:
          - service: light.turn_off
            target:
              floor_id: upstairs
              exclude:
                label_id: quiet
          - wait_for_trigger:
              - platform: device
                device_id: abc123
                entity_id: 0123456789abcdef0123456789abcdef
`.replaceAll("\n", "\r\n");
  assert.deepEqual(targets(text), [
    "entity:light.hall",
    "entity:light.kitchen",
    "entity:sensor.lux",
    "entity:input_number.limit",
    "area:café",
    "floor:upstairs",
    "label:quiet",
    "device:abc123",
  ]);
});

test("legacy service data and modern targets exclude variables and unrelated payloads", () => {
  assert.deepEqual(
    targets(
      `sequence:
  - variables:
      target: {entity_id: light.fake}
  - service: script.start
    data:
      entity_id: script.test
      variables:
        entity_id: light.fake
  - action: light.turn_on
    target:
      entity_id: [all, none, "{{ variable }}", light.real]
      label_id: [all, none, '{{ variable }}']
`,
      "script",
    ),
    ["entity:script.test", "entity:light.real"],
  );
});

test("inspect dashboard rows, badges, visibility, gestures and nested cards", () => {
  assert.deepEqual(
    targets(
      `views:
  - badges: [sun.sun, {entity: sensor.room}]
    sections:
      - visibility:
          - condition: state
            entity: binary_sensor.present
        cards:
          - type: conditional
            conditions:
              - entity: light.entry
            card:
              type: entities
              entities:
                - light.desk
                - entity: light.bed
                  tap_action:
                    action: perform-action
                    perform_action: light.turn_off
                    target: {area_id: bedroom}
          - type: custom:test
            entity: light.fake
            cards: [{entity: light.fake}]
`,
      "dashboard",
    ),
    [
      "entity:sun.sun",
      "entity:sensor.room",
      "entity:binary_sensor.present",
      "entity:light.entry",
      "entity:light.desk",
      "entity:light.bed",
      "area:bedroom",
    ],
  );
});

test("skip aliases, escaped values, templates, malformed drafts and blueprint inputs", () => {
  const prefix =
    "actions:\n  - action: light.turn_on\n    target:\n      entity_id: ";
  for (const value of [
    "*lamp",
    '"light.\\u0061"',
    "'{{ lamp }}'",
    "[light.hall",
    "all",
    "none",
    "light.bad #\n      entity_id: light.new",
  ])
    assert.deepEqual(
      targets("variables: {lamp: &lamp light.hall}\n" + prefix + value),
      [],
    );
  assert.deepEqual(targets("use_blueprint: {}\n" + prefix + "light.hall"), []);
});

test("quoted registry IDs and device actions keep their own target kinds", () => {
  assert.deepEqual(
    targets(
      `sequence:
  - type: turn_on
    domain: light
    device_id: abc
    entity_id: 0bfc331d88964d9da656cefb592fb12f
  - action: light.turn_off
    target:
      entity_id: &lamp light.hall
      area_id: '123'
      label_id: "true"
  - action: light.turn_on
    target:
      entity_id: *lamp`,
      "script",
    ),
    ["device:abc", "area:123", "label:true"],
  );
});

test("linked files check literal targets beside Home Assistant references", () => {
  const script = `    sequence:
      - action: light.turn_on
        target:
          entity_id: [light.hall, !secret light.key, !input light.input]
          area_id: !input kitchen
          label_id: !env_var EXAMPLE
          device_id: !include devices.yaml
`;
  const automation = `    triggers:
      - trigger: state
        entity_id: binary_sensor.motion
    actions: !include actions.yaml
`;
  const text =
    "script:\n  lamp:\n" + script + "automation:\n  -\n" + automation;
  const refs = configurationTargets(sections(text, undefined));
  assert.deepEqual(
    refs.map(({ id }) => id),
    ["light.hall", "binary_sensor.motion"],
  );
  for (const ref of refs) assert.equal(text.slice(ref.start, ref.end), ref.id);
  assert.equal(scanTargets(script, "script"), undefined);
  assert.deepEqual(
    configurationTargets(
      sections(script.replace("!input", "!unexpected"), "script"),
    ),
    [],
  );
});

test("a file is read once, and each new version again in its own offsets", () => {
  const one =
    "- actions:\n    - action: light.turn_on\n      target: {area_id: hall}\n";
  const other = one.replace("hall", "attic");
  const parts = sections(one + other, "automation");
  const refs = configurationTargets(parts);
  assert.deepEqual(
    refs.map(({ id }) => id),
    ["hall", "attic"],
  );
  configurationTargets(parts).forEach((ref, i) => assert.equal(ref, refs[i]));

  const text = one + "# A line more\n" + other;
  const shifted = configurationTargets(sections(text, "automation"));
  for (const ref of shifted)
    assert.equal(text.slice(ref.start, ref.end), ref.id);
  assert.notEqual(shifted[1].start, refs[1].start);
});

test("dashboard refactors include literal utility and picture fields in real card slots", () => {
  assert.deepEqual(
    targets(
      `views:
  - cards:
      - type: conditional
        card: {type: picture-glance, image_entity: 'image.porch', camera_image: camera.porch}
      - type: area
        exclude_entities: [light.lamp, "light.porch"]
      - type: markdown
        entity_id: light.lamp
      - type: logbook
        target:
          area_id: hall
          label_id: [first, second]
          device_id: abc
          entity_id: sensor.hall
          floor_id: upper
`,
      "dashboard",
    ),
    [
      "entity:image.porch",
      "entity:camera.porch",
      "entity:light.lamp",
      "entity:light.porch",
      "entity:light.lamp",
      "area:hall",
      "label:first",
      "label:second",
      "device:abc",
      "entity:sensor.hall",
      "floor:upper",
    ],
  );
});

test("dashboard refactors leave unsafe or unrelated card options alone", () => {
  assert.deepEqual(
    targets(
      `views:
  - cards:
      - type: custom:stack
        cards: [{type: markdown, entity_id: sensor.hidden}]
      - {type: picture, camera_image: camera.wrong}
      - {type: picture-elements, image_entity: [image.wrong]}
      - {type: markdown, entity_id: &shared [light.hidden]}
      - {type: area, exclude_entities: light.scalar}
      - {type: logbook, target: {entity_id: !!str light.secret}}
      - {type: logbook, target: &shared_target {area_id: hidden}}
      - type: entities
        entities: [{type: picture, image_entity: image.hidden}]
`,
      "dashboard",
    ),
    [],
  );
});

test("a target knows its step and what it leaves out", () => {
  const text = `triggers:
  - trigger: light.turned_on
    target: {area_id: hall, exclude: {device_id: [lamp], entity_id: light.a}}
actions:
  - action: light.turn_off
    target: {area_id: study, exclude: {area_id: "{{ room }}"}}
    data: {entity_id: light.b}
`;
  const steps = targetReferences(text, "automation").map(({ id, step }) => [
    id,
    step,
  ]);
  assert.deepEqual(steps, [
    [
      "hall",
      {
        scope: "trigger",
        name: "light.turned_on",
        excluded: [
          { kind: "device", id: "lamp" },
          { kind: "entity", id: "light.a" },
        ],
      },
    ],
    ["lamp", undefined],
    ["light.a", undefined],
    ["study", { scope: "action", name: "light.turn_off", excluded: undefined }],
    ["light.b", undefined],
  ]);
});

test("a button on a dashboard has a step as well", () => {
  const text = `views:
  - cards:
      - type: button
        tap_action:
          action: perform-action
          perform_action: light.turn_off
          target: {area_id: hall}
`;
  assert.deepEqual(targetReferences(text, "dashboard")[0].step, {
    scope: "action",
    name: "light.turn_off",
    excluded: [],
  });
});
