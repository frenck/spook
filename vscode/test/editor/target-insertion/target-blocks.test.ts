import assert from "node:assert/strict";
import test from "node:test";
import { parse } from "yaml";
import { homeData } from "../../../src/editor/home/home-data.ts";
import { targetSlot } from "../../../src/editor/target-insertion/target-slot.ts";
import {
  applicableBlocks,
  targetChoices,
  targetSnippet,
} from "../../../src/editor/target-insertion/target-blocks.ts";

function slot(text: string, kind: "automation" | "script" = "automation") {
  return targetSlot(
    { kind, text: text.replace("|", ""), start: 10, current: () => true },
    text.indexOf("|") + 10,
  );
}

test("recognize only empty rows in automation and script lists", () => {
  assert.equal(slot("triggers:\n  - platform: |")?.kind, "trigger");
  assert.equal(slot("sequence:\n  - if: [|]", "script")?.kind, "condition");
  assert.equal(
    slot("sequence:\n  - wait_for_trigger: []|", "script")?.kind,
    "trigger",
  );
  assert.equal(slot("conditions:\n  - or:\n      - |")?.kind, "condition");
  for (const text of [
    "triggers:\n  - condition: |",
    "conditions:\n  - condition: state|",
    "variables:\n  conditions: []|",
    "alias: |\n  triggers: []",
    "conditions: &shared\n  - |\nother: *shared",
    "triggers: []| # comment",
    "triggers:\n  - |\n    id: other",
  ])
    assert.equal(slot(text), undefined, text);
});

test("offer only enabled targets with current entity states and registry names", async () => {
  const data = homeData(
    {
      async request<T>(type: string) {
        if (type === "get_states")
          return [
            {
              entity_id: "light.desk",
              state: "on",
              attributes: { friendly_name: "Lamp" },
            },
          ] as T;
        assert.equal(type, "spook/editor/target_registry");
        return {
          areas: [{ id: "on", name: "Office" }],
          devices: [{ id: "001" }, { id: "other", disabled: true }],
          entities: [{ id: "light.desk" }, { id: "light.offline" }],
        } as T;
      },
    },
    ["target.registry"],
  );
  const choices = await targetChoices(data);
  assert.deepEqual(
    choices.map(({ field, id }) => [field, id]),
    [
      ["area_id", "on"],
      ["device_id", "001"],
      ["entity_id", "light.desk"],
    ],
  );
  assert.match(choices[0].detail!, /Office/);
  assert.match(choices[2].detail!, /Lamp/);
});

test("ask the matching Home Assistant endpoint and preserve each target and required tab stops", async () => {
  for (const [kind, command, field, id, operation] of [
    [
      "trigger",
      "get_triggers_for_target",
      "device_id",
      "001",
      "light.turned_on",
    ],
    [
      "condition",
      "get_conditions_for_target",
      "entity_id",
      "light.desk",
      "light.is_on",
    ],
    ["action", "get_services_for_target", "area_id", "on", "light.turn_on"],
  ] as const) {
    const target = { field, id };
    const ids = await applicableBlocks(
      {
        async request<T>(type: string, fields?: Record<string, unknown>) {
          assert.equal(type, command);
          assert.deepEqual(fields, { target: { [field]: id } });
          return [
            operation,
            operation,
            null,
            "bad.$1",
            "state",
            "bad.\nkey",
          ] as T;
        },
      },
      kind,
      target,
    );
    assert.deepEqual(ids, [operation]);
    const metadata = {
      target: { entity: {} },
      fields: {
        level: { required: true },
        bad: { required: false },
        "x:$1": { required: true },
      },
    };
    const data = homeData({
      async request<T>(type: string) {
        assert.equal(type, "get_services");
        return { light: { turn_on: metadata } } as T;
      },
      async subscribe(type, _fields, listener) {
        assert.equal(type, kind + "_platforms/subscribe");
        listener({ [operation]: metadata });
        return () => {};
      },
    });
    const text = kind + "s: []";
    const position = slot(text + "|");
    assert.ok(position);
    const snippet = await targetSnippet(data, position, target, ids[0]);
    assert.ok(snippet);
    const result = parse(
      text.slice(0, position.start - 10) +
        snippet +
        text.slice(position.end - 10),
    );
    assert.deepEqual(result[kind + "s"], [
      {
        [kind]: operation,
        target: { [field]: id },
        [kind === "action" ? "data" : "options"]: { level: "$1" },
      },
    ]);
    data.platforms.dispose();
  }
});
