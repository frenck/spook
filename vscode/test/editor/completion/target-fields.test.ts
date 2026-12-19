import assert from "node:assert/strict";
import test from "node:test";
import { parse } from "yaml";
import { homeData } from "../../../src/editor/home/home-data.ts";
import { automationPosition } from "../../../src/editor/completion/platform-position.ts";
import {
  describe,
  suggestions,
} from "../../../src/editor/completion/suggestions.ts";

function fixture() {
  const effects = ["off", "Sunset", "Alice's scene", "001"];
  const services = {
    light: {
      turn_on: {
        target: { entity: [{ domain: "light" }] },
        fields: {
          effect: { filter: { supported_features: [4] } },
          rgb_color: {
            filter: { attribute: { supported_color_modes: ["rgb"] } },
          },
          transition: { filter: { supported_features: [32] } },
          mode: { required: true, filter: { supported_features: [32] } },
          reference: {
            selector: {
              entity: {
                filter: [{ domain: "sensor", device_class: "temperature" }],
              },
            },
          },
        },
      },
    },
    cover: {
      toggle: {
        target: { entity: [{ domain: "cover", supported_features: [3] }] },
      },
    },
  };
  const states = [
    {
      entity_id: "light.desk",
      state: "on",
      attributes: {
        friendly_name: "Desk",
        effect_list: effects,
        supported_features: 4,
        supported_color_modes: ["rgb"],
      },
    },
    {
      entity_id: "light.table",
      state: "on",
      attributes: {
        effect_list: ["Sunset", "Moon"],
        supported_features: 4,
        supported_color_modes: ["brightness"],
      },
    },
    {
      entity_id: "light.bed",
      state: "on",
      attributes: { effect_list: ["Moon"], supported_features: 4 },
    },
    {
      entity_id: "sensor.room",
      state: "15",
      attributes: { device_class: "temperature" },
    },
    {
      entity_id: "sensor.battery",
      state: "80",
      attributes: { device_class: "battery" },
    },
    {
      entity_id: "cover.open",
      state: "open",
      attributes: { supported_features: 1 },
    },
    {
      entity_id: "cover.door",
      state: "closed",
      attributes: { supported_features: 3 },
    },
    { entity_id: "cover.other", state: "unknown" },
  ];
  const data = homeData(
    {
      async request<T>(type: string) {
        if (type === "get_services") return services as T;
        if (type === "get_states") return states as T;
        assert.equal(type, "spook/editor/target_registry");
        return {
          entities: states.map(({ entity_id: id }) => ({
            id,
            area_id:
              id === "cover.other"
                ? "yard"
                : id.startsWith("cover.")
                  ? "garage"
                  : "room",
          })),
          areas: [
            { id: "garage", name: "Garage" },
            { id: "yard" },
            { id: "room" },
          ],
          devices: [],
          labels: [],
          floors: [],
        } as T;
      },
    },
    ["target.registry"],
  );
  return async (yaml: string, hover?: string) => {
    const text = yaml.replace("|", "");
    const offset = yaml.indexOf("|");
    const span = automationPosition(text, offset);
    assert.ok(span, yaml);
    if (hover) {
      const item = await describe(data, span, hover, { text, offset });
      return item && "label" in item ? [item] : [];
    }
    return suggestions(data, span, text[span.start - 1], { text, offset });
  };
}

function light(ids: string, data: string) {
  return `actions:
  - action: light.turn_on
    target:
      entity_id: ${ids}
    data:
      ${data}`;
}

test("complete exact live options and round-trip YAML strings", async () => {
  const read = fixture();
  for (const quote of ["", "'", '"']) {
    const items = await read(light("light.desk", `effect: ${quote}|${quote}`));
    assert.deepEqual(
      items.map((item) => parse(quote + item.insertText + quote)),
      ["off", "Sunset", "Alice's scene", "001"],
    );
    assert.equal(items[0].detail, "Desk");
  }
  const both = await read(light("[light.desk, light.table]", "effect: |"));
  assert.deepEqual(
    both.map((item) => item.label),
    ["Sunset"],
  );
  assert.deepEqual(
    await read(light("[light.desk, light.bed]", "effect: |")),
    [],
  );
  assert.deepEqual(
    await read(light("[light.desk, light.missing]", "effect: |")),
    [],
  );
});

test("offer supported fields, keep required fields and explain partial support", async () => {
  const read = fixture();
  const items = await read(light("[light.desk, light.table]", "|"));
  assert.deepEqual(
    items.map((item) => item.label),
    ["mode", "effect", "rgb_color", "reference"],
  );
  assert.equal(items[1].suggestValues, true);
  assert.match(items[2].detail!, /1 of 2/);
  const [field] = await read(
    light("light.table", "|rgb_color: [1,2,3]"),
    "rgb_color",
  );
  assert.ok(field.card?.facts?.some((f) => f.value.includes("Not supported")));
  const [effect] = await read(light("light.desk", "|effect: Sunset"), "effect");
  assert.ok(effect.card?.facts?.some((f) => f.value.includes("Sunset")));
  assert.ok(
    (await read(light("light.missing", "|"))).some(
      (i) => i.label === "transition",
    ),
  );
  assert.deepEqual(
    (await read(light("light.table", "reference: |"))).map((i) => i.label),
    ["sensor.room"],
  );
});

test("show capability matches without hiding unknown or already written targets", async () => {
  const read = fixture();
  const target = "sequence:\n  - action: cover.toggle\n    target:\n      ";
  assert.deepEqual(
    (await read(target + "entity_id: |")).map((i) => i.label),
    ["cover.door", "cover.other"],
  );
  const areas = await read(target + "area_id: |");
  assert.deepEqual(
    areas.map((i) => i.label),
    ["garage", "yard"],
  );
  assert.match(areas[0].detail!, /1 of 2 match/);
  const [area] = await read(target + "area_id: |garage", "garage");
  assert.equal(area.card?.facts?.[0].value, "1 of 2 match");
  assert.equal(
    (await read(target + "entity_id: |cover.open", "cover.open")).length,
    1,
  );
});
