import assert from "node:assert/strict";
import test from "node:test";

import { parse } from "yaml";

import { automationPosition } from "../../../src/editor/completion/platform-position.ts";
import {
  describe,
  suggestions,
} from "../../../src/editor/completion/suggestions.ts";
import { homeData, watchHome } from "../../../src/editor/home/home-data.ts";
import { targetItems } from "../../../src/editor/targets/target-suggestions.ts";

const action = "sequence:\n  - action: light.turn_on\n    ";
const target = action + "target:\n      ";
function cursor(source: string) {
  const span = automationPosition(source.replace("|", ""), source.indexOf("|"));
  assert.ok(span, source);
  return span;
}

function home(state = "on") {
  const requests: string[] = [];
  const data = homeData(
    {
      async request<T>(type: string) {
        requests.push(type);
        if (type === "get_services")
          return {
            light: {
              turn_on: {
                target: { entity: [{ domain: "light" }] },
                fields: { destination: { selector: { area: {} } } },
              },
            },
          } as T;
        if (type === "get_states")
          return [
            {
              entity_id: "light.desk",
              state,
              attributes: { friendly_name: "Reading light" },
            },
            { entity_id: "sensor.room", state: "5" },
          ] as T;
        assert.equal(type, "spook/editor/target_registry");
        return {
          entities: [
            { id: "light.desk", device_id: "001", aliases: ["Night lamp"] },
            { id: "light.offline", name: "Dormant" },
            { id: "light.old", name: "Old", disabled: true },
            { id: "sensor.room", area_id: "kitchen" },
          ],
          devices: [{ id: "001", name: "Desk", area_id: "work" }],
          areas: [
            { id: "work", name: "Office", floor_id: "upper" },
            { id: "kitchen", name: "Kitchen" },
          ],
          floors: [{ id: "upper", name: "Upstairs" }],
          labels: [{ id: "off", name: "Off duty" }],
        } as T;
      },
    },
    ["target.registry"],
  );
  return { data, requests };
}

test("flow target completion preserves a quoted device ID and neighboring fields", async () => {
  const { data } = home();
  const source =
    "actions: [{action: light.turn_on, target: {device_id: '0|1', area_id: work}}]";
  const span = cursor(source);
  const [device] = await suggestions(data, span, "'");
  const text = source.replace("|", "");
  const result =
    text.slice(0, span.start) + device.insertText + text.slice(span.end);
  assert.deepEqual(parse(result).actions[0].target, {
    device_id: "001",
    area_id: "work",
  });
});

test("complete named targets, exclusions and selector fields using canonical IDs", async () => {
  const { data } = home();
  const values = async (source: string, quote = "") =>
    suggestions(data, cursor(source), quote);
  assert.deepEqual(
    (await values(target + "|")).map((item) => item.label),
    ["entity_id", "device_id", "area_id", "floor_id", "label_id"],
  );
  const area = await values(target + "area_id: |");
  assert.deepEqual(
    area.map((item) => item.displayName),
    ["Office"],
  );
  assert.equal(area[0].insertText, "work");
  assert.equal(
    (await values(target + "floor_id: |"))[0].displayName,
    "Upstairs",
  );
  assert.equal(
    parse((await values(target + "device_id: |"))[0].insertText!),
    "001",
  );
  assert.equal(
    (await values(target + "device_id: '|'", "'"))[0].insertText,
    "001",
  );
  assert.equal(
    parse(
      (
        await values(
          target + "area_id: work\n      exclude:\n        label_id: |",
        )
      )[0].insertText!,
    ),
    "off",
  );
  assert.deepEqual(
    await values(target + "device_id:\n        - '001'\n        - |"),
    [],
  );
  assert.equal(
    (await values(action + "data:\n      destination: |")).length,
    2,
  );
  assert.ok(
    (
      await describe(data, cursor(target + "device_id: 0|01"), "001")
    )?.detail?.includes("Desk"),
  );
});

test("entity search includes aliases, friendly names and inherited locations, with availability on hover", async () => {
  const { data } = home();
  const position = cursor(target + "entity_id: |");
  const items = await suggestions(data, position, "");
  assert.deepEqual(
    items.map((item) => item.label),
    ["light.desk"],
  );
  assert.equal(items[0].displayName, "Reading light");
  for (const word of ["Night lamp", "Reading light", "Office", "Upstairs"])
    assert.ok(items[0].filterText?.includes(word));
  assert.match(
    (await describe(data, position, "light.old"))?.detail ?? "",
    /Disabled/,
  );
  assert.match(
    (await describe(data, position, "light.offline"))?.detail ?? "",
    /No current state/,
  );
  assert.equal(await describe(data, position, "light.unknown"), undefined);
});

test("an entity to choose shows its device, area, floor and labels", async () => {
  const data = homeData(
    {
      async request<T>(type: string) {
        if (type === "get_states")
          return [
            {
              entity_id: "light.hue_7",
              state: "on",
              attributes: { friendly_name: "Ceiling" },
            },
          ] as T;
        return {
          entities: [
            { id: "light.hue_7", device_id: "lamp", labels: ["night"] },
          ],
          devices: [{ id: "lamp", name: "Hue lamp", area_id: "kitchen" }],
          areas: [{ id: "kitchen", name: "Kitchen", floor_id: "ground" }],
          floors: [{ id: "ground", name: "Ground floor" }],
          labels: [{ id: "night", name: "Night light" }],
        } as T;
      },
    },
    ["target.registry"],
  );
  const [item] = await targetItems(data, "entity", "");
  assert.equal(
    item.entityPreview?.label.description,
    "Kitchen · Ceiling · Ground floor",
  );
  assert.deepEqual(item.entityPreview?.card(), {
    kind: "entity",
    title: "Ceiling",
    value: "on",
    facts: [
      { label: "Device", value: "Hue lamp" },
      { label: "Area", value: "Kitchen" },
      { label: "Floor", value: "Ground floor" },
    ],
    labels: "Night light",
  });
});

test("concurrent lookups share a snapshot, invalidated on registry events", async () => {
  const { data, requests } = home();
  const events = new Map<unknown, (event: unknown) => void>();
  const stop = watchHome(
    {
      async subscribe(_, fields, listener) {
        events.set(fields.event_type, listener);
        return () => {
          events.delete(fields.event_type);
        };
      },
    },
    data,
  );
  await Promise.all([data.targets(), data.targets()]);
  assert.equal(requests.length, 1);
  events.get("area_registry_updated")!({});
  await data.targets();
  assert.equal(requests.length, 2);
  stop();
  await Promise.resolve();
  assert.equal(events.size, 0);
});

test("device suggestions and hover distinguish unavailable entities from compatibility", async () => {
  const { data } = home("unavailable");
  const position = cursor(target + "device_id: |");
  const [item] = await suggestions(data, position, "");
  assert.equal(item.label, "001");
  assert.match(
    item.detail ?? "",
    /enabled entities on this device are unavailable/,
  );
  assert.match(item.detail ?? "", /· 1 light$/);
  const hover = await describe(data, position, "001");
  assert.match(
    hover?.card?.value ?? "",
    /enabled entities on this device are unavailable/,
  );
});

test("renamed devices stay searchable while unavailable readings and disabled entities show no misleading units", async () => {
  const data = homeData(
    {
      async request<T>(type: string) {
        if (type === "get_states")
          return ["unavailable", "unknown", "21", "22"].map((state, index) => ({
            entity_id: "sensor.room_" + index,
            state,
            attributes: {
              friendly_name: "Temperature",
              unit_of_measurement: "°C",
            },
          })) as T;
        assert.equal(type, "spook/editor/target_registry");
        return {
          entities: [0, 1, 2, 3].map((index) => ({
            id: "sensor.room_" + index,
            device_id: "abc",
            disabled: index === 3,
            aliases: ["West wing"],
          })),
          devices: [{ id: "abc", name: "Library thermostat" }],
        } as T;
      },
    },
    ["target.registry"],
  );
  const items = await targetItems(data, "entity", "");
  assert.deepEqual(
    items.map((item) => item.label),
    ["sensor.room_0", "sensor.room_1", "sensor.room_2"],
  );
  for (const [index, reading] of [
    "unavailable",
    "unknown",
    "21 °C",
    "Disabled",
  ].entries()) {
    const [hover] = await targetItems(
      data,
      "entity",
      "",
      undefined,
      "sensor.room_" + index,
    );
    assert.equal(hover.card?.value, reading);
    assert.equal(
      hover.detail,
      "Temperature · " + reading + " · Library thermostat",
    );
    if (index < items.length) {
      assert.equal(items[index].detail, hover.detail);
      assert.match(items[index].filterText!, /Library thermostat/);
      assert.match(items[index].filterText!, /West wing/);
    }
  }
});

test("a climate mode does not take the temperature unit", async () => {
  const data = homeData({
    async request<T>(type: string) {
      assert.equal(type, "get_states");
      return [
        {
          entity_id: "climate.room",
          state: "heat",
          attributes: { unit_of_measurement: "°C" },
        },
      ] as T;
    },
  });
  const [item] = await targetItems(data, "entity", "");
  assert.equal(item.detail, "heat");
  assert.equal(item.displayName, undefined);
});

const notificationSchema = {
  type: "object",
  properties: { message: {}, title: {}, notification_id: {} },
  additionalProperties: false,
  required: ["message"],
};

function notificationHome(meta: unknown, schema: unknown) {
  const calls: string[] = [];
  const data = homeData(
    {
      async request<T>(type: string) {
        calls.push(type);
        if (type === "get_services")
          return { persistent_notification: { create: meta } } as T;
        if (type === "spook/editor/action_schema") {
          if (schema instanceof Error) throw schema;
          return { schema } as T;
        }
        if (type === "get_states")
          return [{ entity_id: "light.desk", state: "on" }] as T;
        throw new Error("Unexpected request");
      },
    },
    ["action.schema"],
  );
  return { data, calls };
}

test("a known closed action without target fields offers no target keys or values", async () => {
  const { data, calls } = notificationHome(
    { fields: notificationSchema.properties },
    notificationSchema,
  );
  const prefix = target.replace(
    "light.turn_on",
    "persistent_notification.create",
  );
  for (const suffix of ["|", "entity_id: |", "exclude:\n        area_id: |"])
    assert.deepEqual(await suggestions(data, cursor(prefix + suffix), ""), []);
  assert.deepEqual(calls, ["get_services", "spook/editor/action_schema"]);
  const hover = await describe(
    data,
    cursor(prefix + "entity_id: light.de|sk"),
    "light.desk",
  );
  assert.ok(hover && "label" in hover);
  assert.equal(hover.label, "light.desk");
});

test("incomplete or conflicting action descriptions keep target suggestions available", async () => {
  const prefix = target.replace(
    "light.turn_on",
    "persistent_notification.create",
  );
  const metadata = { fields: {} };
  for (const [meta, schema] of [
    [undefined, notificationSchema],
    [{}, notificationSchema],
    [{ target: {}, fields: {} }, notificationSchema],
    [{ fields: { entity_id: {} } }, notificationSchema],
    [metadata, { ...notificationSchema, properties: { floor_id: {} } }],
    [metadata, { ...notificationSchema, additionalProperties: true }],
    [metadata, { ...notificationSchema, patternProperties: { ".*": {} } }],
    [metadata, null],
    [metadata, new Error("offline")],
  ]) {
    const { data } = notificationHome(meta, schema);
    const items = await suggestions(data, cursor(prefix + "|"), "");
    assert.deepEqual(
      items.map((item) => item.label),
      ["entity_id"],
    );
  }
  const { data, calls } = notificationHome(metadata, notificationSchema);
  const items = await suggestions(
    data,
    cursor(target.replace("light.turn_on", "custom.unknown") + "|"),
    "",
  );
  assert.equal(items[0].label, "entity_id");
  assert.deepEqual(calls, ["get_services"]);
});

test("devices with the same name in different rooms keep distinct completion details", async () => {
  const data = homeData(
    {
      async request<T>(type: string) {
        if (type === "get_states") return [] as T;
        assert.equal(type, "spook/editor/target_registry");
        return {
          devices: [
            { id: "001", name: "Desk", area_id: "work" },
            { id: "002", name: "Desk", area_id: "kitchen" },
          ],
          areas: [
            { id: "work", name: "Office", floor_id: "upper" },
            { id: "kitchen", name: "Kitchen" },
          ],
          floors: [{ id: "upper", name: "Upstairs" }],
        } as T;
      },
    },
    ["target.registry"],
  );
  const items = await targetItems(data, "device", "");
  assert.deepEqual(
    items.map((item) => [item.label, item.detail]),
    [
      ["001", "Desk · Office · Upstairs"],
      ["002", "Desk · Kitchen"],
    ],
  );
  const [hover] = await targetItems(data, "device", "", undefined, "002");
  assert.equal(hover.detail, items[1].detail);
});

test("domain fast path preserves alternatives, unknowns, exclusions and hover", async () => {
  const { data } = home();
  async function labels(entity: unknown) {
    return (await targetItems(data, "entity", "", { entity })).map(
      (item) => item.label,
    );
  }
  const both = ["light.desk", "sensor.room"];
  assert.deepEqual(
    await labels([{ domain: "light" }, { domain: ["sensor"] }]),
    both,
  );
  assert.deepEqual(await labels({ domain: ["switch", "sensor"] }), [
    "sensor.room",
  ]);
  assert.deepEqual(await labels({ domain: "lightbulb" }), []);
  assert.deepEqual(await labels([{ domain: "light" }, { domain: 123 }]), both);
  assert.deepEqual(
    await labels({ domain: "light", exclude_entities: ["light.desk"] }),
    [],
  );
  assert.deepEqual(
    await labels({ filter: [{ domain: "sensor" }], domain: "light" }),
    [],
  );
  const [outside] = await targetItems(
    data,
    "entity",
    "",
    { entity: { domain: "light" } },
    "sensor.room",
  );
  assert.equal(outside.label, "sensor.room");
});

test("repeated area, name and floor appear once in the label while the card retains all three", async () => {
  const data = homeData(
    {
      async request<T>(type: string) {
        if (type === "get_states")
          return [
            {
              entity_id: "light.desk",
              state: "on",
              attributes: { friendly_name: "Studio" },
            },
          ] as T;
        return {
          entities: [{ id: "light.desk", area_id: "work" }],
          areas: [{ id: "work", name: "Studio", floor_id: "upper" }],
          floors: [{ id: "upper", name: "Studio" }],
        } as T;
      },
    },
    ["target.registry"],
  );
  const [item] = await targetItems(data, "entity", "");
  assert.equal(item.entityPreview?.label.description, "Studio");
  assert.deepEqual(item.entityPreview?.card().facts, [
    { label: "Area", value: "Studio" },
    { label: "Floor", value: "Studio" },
  ]);
});
