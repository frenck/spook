import assert from "node:assert/strict";
import test from "node:test";
import {
  targetAt,
  explanation,
} from "../../../../src/editor/explore/targets/target-explanation.ts";

test("the selected step sends only static target fields and exclusions", () => {
  const text = `actions:
  - choose:
      - sequence:
          - action: light.turn_on
            target:
              area_id: [lounge, study, lounge]
              floor_id: upper
              exclude:
                device_id: d1
                entity_id: light.desk
            data:
              brightness: "{{ value }}"
              target: {entity_id: light.fake}
    default:
      - service: switch.turn_off
        target: {label_id: away}`;
  for (const name of ["light.turn_on", "target:", "lounge", "light.desk"])
    assert.deepEqual(targetAt(text, text.indexOf(name)), {
      area_id: ["lounge", "study"],
      floor_id: ["upper"],
      exclude: { device_id: ["d1"], entity_id: ["light.desk"] },
    });
  assert.equal(targetAt(text, text.indexOf("light.fake")), undefined);
  assert.deepEqual(targetAt(text, text.indexOf("switch.turn_off")), {
    label_id: ["away"],
  });
});

test("nested platform targets are restricted to recognized trigger and condition slots", () => {
  const text = `sequence:
  - wait_for_trigger:
      - trigger: light.turned_on
        target: {entity_id: light.reading}
  - if:
      - condition: light.is_on
        target: {area_id: study}
    then: []`;
  assert.deepEqual(targetAt(text, text.indexOf("light.reading")), {
    entity_id: ["light.reading"],
  });
  assert.deepEqual(targetAt(text, text.indexOf("study")), {
    area_id: ["study"],
  });
});

test("reject a dynamic selection as a whole, including an unsafe exclusion", () => {
  for (const raw of [
    "{area_id: hall, exclude: {device_id: '{{ device }}'}}",
    "{area_id: [hall, '{{ area }}']}",
    "{area_id: hall, area_id: kitchen}",
    "{unknown: value, area_id: hall}",
    "{exclude: {area_id: hall}}",
    "{area_id: !secret name}",
    "{entity_id: light}",
    "{entity_id: all}",
    "{area_id: &group hall}",
    "{area_id: *group}",
    "{area_id: hall, exclude: {exclude: {area_id: hall}}}",
    "{area_id: hall, exclude: {}}",
    "{area_id: [hall}",
  ]) {
    const text = "actions:\n  - action: light.turn_on\n    target: " + raw;
    assert.equal(targetAt(text, text.indexOf("target")), undefined, raw);
  }
});

test("overlapping groups retain attribution without double counting removals", () => {
  const area = { type: "area", id: "hall" };
  const floor = { type: "floor", id: "upper" };
  const label = { type: "label", id: "sleep" };
  const effect = { type: "device", id: "d1" };
  const idle = { type: "entity", id: "light.unrelated" };
  const result = explanation({
    includes: [
      { ...area, entities: ["light.one"] },
      { ...floor, entities: ["light.one", "light.two"] },
      { ...label, entities: [] },
    ],
    excludes: [
      {
        ...effect,
        removed: [
          { ...area, entities: ["light.one"] },
          { ...floor, entities: ["light.one"] },
        ],
      },
      { ...idle, removed: [] },
    ],
  });
  assert.equal(result.entities.size, 2);
  assert.deepEqual(result.entities.get("light.one"), {
    includes: [area, floor],
    excludes: [effect],
  });
  assert.deepEqual(result.entities.get("light.two"), {
    includes: [floor],
    excludes: [],
  });
  assert.deepEqual(result.empty, [label]);
  assert.deepEqual(result.ineffective, [idle]);
});

test("malformed explanations never report partial results", () => {
  const group = { type: "area", id: "hall", entities: ["light.one"] };
  for (const raw of [
    null,
    { includes: [] },
    { includes: [group], excludes: [group] },
    { includes: [{ ...group, entities: ["bad"] }], excludes: [] },
    {
      includes: [group],
      excludes: [{ ...group, removed: [{ entities: ["light.unrelated"] }] }],
    },
  ])
    assert.throws(() => explanation(raw), /incomplete/);
});
