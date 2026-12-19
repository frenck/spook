import assert from "node:assert/strict";
import test from "node:test";
import { parse } from "yaml";
import { homeData, watchHome } from "../../../src/editor/home/home-data.ts";
import { automationPosition } from "../../../src/editor/completion/platform-position.ts";
import {
  describe,
  suggestions,
} from "../../../src/editor/completion/suggestions.ts";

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
  assert.match(item.detail ?? "", /1 of 1 match/);
  const hover = await describe(data, position, "001");
  assert.match(
    hover?.card?.value ?? "",
    /enabled entities on this device are unavailable/,
  );
});
