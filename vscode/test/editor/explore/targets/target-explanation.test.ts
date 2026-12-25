import assert from "node:assert/strict";
import test from "node:test";

import {
  compareTargetsAt,
  explanation,
  targetChange,
  targetPreview,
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
    assert.deepEqual(targetPreview(text, text.indexOf(name))?.target, {
      area_id: ["lounge", "study"],
      floor_id: ["upper"],
      exclude: { device_id: ["d1"], entity_id: ["light.desk"] },
    });
  assert.equal(
    targetPreview(text, text.indexOf("light.fake"))?.target,
    undefined,
  );
  assert.deepEqual(
    targetPreview(text, text.indexOf("switch.turn_off"))?.target,
    {
      label_id: ["away"],
    },
  );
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
  assert.deepEqual(targetPreview(text, text.indexOf("light.reading"))?.target, {
    entity_id: ["light.reading"],
  });
  assert.deepEqual(targetPreview(text, text.indexOf("study"))?.target, {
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
    const offset = text.indexOf("target");
    assert.deepEqual(
      compareTargetsAt(text, text, offset),
      { reason: "current" },
      raw,
    );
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

const saved = `actions:
  - action: light.turn_on
    target:
      area_id: hall
  - action: switch.turn_off
    target: {entity_id: switch.fan}
  - delay: 5`;

test("the edited step is compared with the same step as saved", () => {
  const draft = saved
    .replace("area_id: hall", "area_id: [hall, study]")
    .replace("delay: 5", "delay: 10");
  assert.deepEqual(compareTargetsAt(saved, draft, draft.indexOf("study")), {
    before: { area_id: ["hall"] },
    after: { area_id: ["hall", "study"] },
    step: { scope: "action", name: "light.turn_on" },
  });
  assert.deepEqual(
    compareTargetsAt(saved, draft, draft.indexOf("switch.turn_off")),
    {
      before: { entity_id: ["switch.fan"] },
      after: { entity_id: ["switch.fan"] },
      step: { scope: "action", name: "switch.turn_off" },
    },
  );
});

test("a saved step without a target reached nothing", () => {
  const before = "actions:\n  - action: light.turn_on\n    data: {}";
  const draft =
    "actions:\n  - action: light.turn_on\n    target: {area_id: hall}";
  assert.deepEqual(compareTargetsAt(before, draft, draft.indexOf("hall")), {
    before: undefined,
    after: { area_id: ["hall"] },
    step: { scope: "action", name: "light.turn_on" },
  });
});

test("moved, inserted or swapped steps are never paired with the wrong step", () => {
  const moved = `actions:
  - action: switch.turn_off
    target: {entity_id: switch.fan}
  - action: light.turn_on
    target:
      area_id: hall
  - delay: 5`;
  const inserted = saved.replace(
    "actions:\n",
    "actions:\n  - action: light.turn_on\n    target: {area_id: study}\n",
  );
  const shifted = saved.replace("actions:\n", "actions:\n  - delay: 1\n");
  const wrapped = saved
    .replace(
      "  - action: light.turn_on\n    target:\n      area_id: hall\n",
      "",
    )
    .replace(
      "  - delay: 5",
      "  - delay: 5\n  - sequence:\n      - action: light.turn_on\n        target: {area_id: hall}",
    );
  for (const draft of [moved, inserted, shifted, wrapped])
    assert.deepEqual(
      compareTargetsAt(saved, draft, draft.lastIndexOf("hall")),
      { reason: "moved" },
      draft,
    );
});

test("a step at the same place is not paired when its siblings were reshuffled", () => {
  const before = `actions:
  - action: light.turn_on
    target: {area_id: hall}
  - delay: 1
  - action: light.turn_on
    target: {area_id: study}`;
  const draft = `actions:
  - delay: 1
  - action: light.turn_on
    target: {area_id: study}
  - action: light.turn_on
    target: {area_id: attic}`;
  assert.deepEqual(compareTargetsAt(before, draft, draft.indexOf("attic")), {
    reason: "moved",
  });
});

test("refuse a comparison that cannot be read on either side", () => {
  const dynamic = saved.replace("area_id: hall", "area_id: '{{ area }}'");
  assert.deepEqual(compareTargetsAt(saved, dynamic, dynamic.indexOf("area")), {
    reason: "current",
  });
  assert.deepEqual(compareTargetsAt(dynamic, saved, saved.indexOf("hall")), {
    reason: "saved",
  });
  assert.deepEqual(
    compareTargetsAt("actions: [", saved, saved.indexOf("hall")),
    {
      reason: "saved",
    },
  );
  const aliased = saved.replace("area_id: hall", "area_id: &a hall");
  assert.deepEqual(compareTargetsAt(aliased, saved, saved.indexOf("hall")), {
    reason: "saved",
  });
});

test("changes count what the target reaches after exclusions", () => {
  const hall = { type: "area", id: "hall" };
  const study = { type: "area", id: "study" };
  const desk = { type: "entity", id: "light.desk" };
  const before = explanation({
    includes: [{ ...hall, entities: ["light.one", "light.desk"] }],
    excludes: [],
  });
  const after = explanation({
    includes: [
      { ...hall, entities: ["light.one", "light.desk"] },
      { ...study, entities: ["light.two", "light.desk"] },
    ],
    excludes: [
      {
        ...desk,
        removed: [
          { ...hall, entities: ["light.desk"] },
          { ...study, entities: ["light.desk"] },
        ],
      },
    ],
  });
  assert.deepEqual(targetChange(before, after), {
    added: ["light.two"],
    removed: ["light.desk"],
    kept: 1,
  });
  assert.deepEqual(targetChange(undefined, before), {
    added: ["light.desk", "light.one"],
    removed: [],
    kept: 0,
  });
  assert.deepEqual(targetChange(before, before), {
    added: [],
    removed: [],
    kept: 2,
  });
});

test("preview distinguishes whole target templates, exclusions and invalid fields", () => {
  const text = (value: string) =>
    "triggers:\n  - trigger: light.turned_on\n    target: " + value;
  const preview = (value: string) =>
    targetPreview(text(value), text(value).indexOf("light."));
  const whole = preview("'{{ selection }}'");
  assert.equal(whole?.unresolved[0].field, "target");
  assert.equal(whole?.target, undefined);
  const partial = preview("{area_id: hall, exclude: '{{ skip }}'}");
  assert.deepEqual(partial?.target, { area_id: ["hall"] });
  assert.equal(partial?.unresolved[0].exclude, true);
  for (const bad of [
    "{area_id: hall, exclude: {entity_id: bad}}",
    "{area_id: hall, typo: '{{ unknown }}'}",
    "{area_id: [hall, null]}",
    "{area_id: hall, exclude: {}}",
    "{area_id: hall, exclude: !secret skip}",
  ])
    assert.equal(preview(bad), undefined);
});
