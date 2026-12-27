import assert from "node:assert/strict";
import test from "node:test";

import { parse } from "yaml";

import { homeData } from "../../../src/editor/home/home-data.ts";
import {
  applicableBlocks,
  blockChoices,
  targetChoices,
  targetSnippet,
} from "../../../src/editor/target-insertion/target-blocks.ts";
import { targetSlot } from "../../../src/editor/target-insertion/target-slot.ts";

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
  const choices = (await targetChoices(data))("").items;
  assert.deepEqual(
    choices.map(({ field, id }) => [field, id]),
    [
      ["area_id", "on"],
      ["device_id", "001"],
      ["entity_id", "light.desk"],
    ],
  );
  assert.equal(choices[0].label, "Office");
  assert.match(choices[0].description, /Area · on/);
  assert.equal(choices[2].label, "Lamp");
  assert.equal(choices[2].detail, "on");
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

test("label targets keep their IDs through translated platform choices and insertion", async () => {
  const data = homeData(
    {
      async request<T>(type: string, fields?: Record<string, unknown>) {
        if (type === "spook/editor/target_registry")
          return { labels: [{ id: "on", name: "Evening" }] } as T;
        if (type === "get_states") return [] as T;
        if (type === "frontend/get_translations")
          return {
            resources:
              fields?.category === "title"
                ? { "component.light.title": "Verlichting" }
                : { "component.light.conditions.is_on.name": "Is aan" },
          } as T;
        throw new Error(type);
      },
      async subscribe(_type, _fields, listener) {
        listener({ "light.is_on": { name: "Is on", target: { entity: {} } } });
        return () => {};
      },
    },
    ["target.registry"],
    "nl",
  );
  const [label] = (await targetChoices(data))("").items;
  assert.equal(label.field, "label_id");
  assert.equal(label.label, "Evening");
  assert.equal(label.description, "Label · on");
  const [choice] = await blockChoices(data, "condition", ["light.is_on"]);
  assert.equal(choice.label, "Verlichting · Is aan");
  assert.equal(choice.description, "light.is_on");
  const position = slot("conditions: []|")!;
  const snippet = await targetSnippet(data, position, label, choice.id);
  assert.equal(
    snippet,
    '\n  - condition: light.is_on\n    target:\n      label_id: "on"',
  );
  data.platforms.dispose();
});

test("operation names remain readable without catalog metadata", async () => {
  const data = homeData({
    async request() {
      throw Error("offline");
    },
  });
  const [item] = await blockChoices(data, "action", ["media_player.volume_up"]);
  assert.equal(item.label, "Media player · Volume up");
  assert.equal(item.id, "media_player.volume_up");
});

test("bounded target picker searches beyond the first page by ID, name, alias and location", async () => {
  const data = homeData(
    {
      async request<T>(type: string) {
        if (type === "get_states")
          return [
            ...Array.from({ length: 300 }, (_, i) => ({
              entity_id: "light.desk_" + i,
              state: "on",
              attributes: {
                friendly_name: i === 0 ? "light.z_desk" : "Büro " + i,
              },
            })),
            {
              entity_id: "light.z_desk",
              state: "off",
              attributes: { friendly_name: "Büro" },
            },
            { entity_id: "light.old", state: "on", attributes: {} },
          ] as T;
        assert.equal(type, "spook/editor/target_registry");
        return {
          areas: [{ id: "office", name: "Office" }],
          entities: [
            { id: "light.z_desk", area_id: "office", aliases: ["study"] },
            { id: "light.old", disabled: true },
          ],
        } as T;
      },
    },
    ["target.registry"],
  );
  const search = await targetChoices(data);
  assert.equal(search("").items.length, 250);
  assert.equal(search("").total, 302);
  assert.ok(!search("").items.some((item) => item.id === "light.z_desk"));
  assert.equal(search("light.z_desk").items[0].id, "light.z_desk");
  assert.equal(search("LIGHT.DESK_299").items[0].id, "light.desk_299");
  assert.equal(search("buro").items[0].id, "light.z_desk");
  assert.equal(search("office buro study").items[0].id, "light.z_desk");
  assert.equal(search("light.old").total, 0);
});
