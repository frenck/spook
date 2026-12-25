import assert from "node:assert/strict";
import test from "node:test";

import { positionAt } from "../../../src/editor/completion/action-position.ts";
import {
  targetContext,
  targetFields,
} from "../../../src/editor/targets/target-position.ts";

function cursor(source: string) {
  const text = source.replace("⌖", "");
  const result = positionAt(text, source.indexOf("⌖"), targetContext);
  if (!result) return;
  const { start, end, ...context } = result;
  return { ...context, replaced: text.slice(start, end) };
}

const action = "sequence:\n  - action: light.turn_on\n    target:\n      ";

test("offer only unused target keys and replace the old colon and spaces", () => {
  assert.deepEqual(cursor(action + "area_id: hall\n      devi⌖ce_id:  abc"), {
    scope: "action",
    name: "light.turn_on",
    kind: "field",
    exclude: false,
    existing: ["area_id"],
    replaced: "device_id:  ",
  });
  assert.equal(cursor(action + "⌖")?.kind, "field");
});

test("complete scalar IDs or block list items without replacing quotes or comments", () => {
  for (const field of targetFields) {
    for (const quote of ["", "'", '"']) {
      const text = action + field + ": " + quote + "ol⌖d" + quote + " # 👻";
      assert.deepEqual(cursor(text), {
        scope: "action",
        name: "light.turn_on",
        field,
        kind: "option",
        exclude: false,
        existing: [],
        replaced: "old",
      });
    }
  }
  assert.deepEqual(
    cursor(
      action +
        "area_id:\r\n        - kitchen\r\n        - 'h⌖all'\r\n        - office",
    ),
    {
      scope: "action",
      name: "light.turn_on",
      kind: "option",
      field: "area_id",
      exclude: false,
      existing: ["kitchen", "office"],
      replaced: "hall",
    },
  );
});

test("keep exclusions separate from positive targets", () => {
  const exclude = action + "area_id: hall\n      exclude:\n        ";
  assert.deepEqual(cursor(exclude + "area_id: room\n        ⌖")?.existing, [
    "area_id",
  ]);
  assert.deepEqual(cursor(exclude + "device_id:\n          - ⌖"), {
    scope: "action",
    name: "light.turn_on",
    kind: "option",
    field: "device_id",
    exclude: true,
    existing: [],
    replaced: "",
  });
});

test("resolve owners through actions, nested conditions and trigger groups", () => {
  for (const [prefix, scope] of [
    ["actions:\n  - if:\n      - condition: light.is_on", "condition"],
    [
      "actions:\n  - wait_for_trigger:\n      - trigger: light.turned_on",
      "trigger",
    ],
    ["triggers:\n  - triggers:\n      - trigger: light.turned_on", "trigger"],
    ["actions:\n  - parallel:\n      - service: light.turn_on", "action"],
  ]) {
    const result = cursor(prefix + "\n        target:\n          label_id: ⌖");
    assert.equal(result?.scope, scope, prefix);
    assert.equal(result?.name, prefix.split(": ").at(-1));
  }
});

test("ignore arbitrary mappings, unknown target keys and indirect owners", () => {
  for (const source of [
    "variables:\n  action: light.turn_on\n  target:\n    area_id: ⌖",
    "actions:\n  - action: light.turn_on\n    data:\n      target:\n        area_id: ⌖",
    "triggers:\n  - trigger: state\n    target:\n      entity_id: ⌖",
    "conditions:\n  - condition: light.is_on\n    options:\n      target:\n        area_id: ⌖",
    "description: |\n  sequence:\n    - action: light.turn_on\n      target:\n        area_id: ⌖",
    action + "made_up_id: ⌖",
    action + "exclude:\n        exclude:\n          area_id: ⌖",
    action + "# area_id: ⌖",
    action.replace("light.turn_on", "'{{ call }}'") + "area_id: ⌖",
    "use_blueprint: {}\n" + action + "⌖",
  ])
    assert.equal(cursor(source), undefined, source);
});

test("flow target values respect action scope, quoting and nested exclusions", () => {
  for (const [suffix, field, exclude, replaced] of [
    ["{area_id: ⌖, entity_id: light.desk}", "area_id", false, ""],
    ["{area_id: hall, device_id: '0⌖01'}", "device_id", false, "001"],
    [
      '{area_id: hall, exclude: {entity_id: "light.de⌖sk"}}',
      "entity_id",
      true,
      "light.desk",
    ],
  ] as const) {
    assert.deepEqual(
      cursor(
        "actions: [{action: light.turn_on, target: " + suffix + "}] # keep",
      ),
      {
        scope: "action",
        name: "light.turn_on",
        kind: "option",
        field,
        exclude,
        existing: [],
        replaced,
      },
    );
  }
});
