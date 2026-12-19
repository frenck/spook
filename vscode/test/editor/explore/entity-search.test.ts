import assert from "node:assert/strict";
import test from "node:test";
import { entitySearch } from "../../../src/editor/explore/entity-search.ts";
import {
  inventory,
  type Leaf,
} from "../../../src/editor/explore/tree/inventory.ts";
import { targetRegistry } from "../../../src/editor/targets/target-registry.ts";

function leaf(id: string, name: string): Leaf {
  return { kind: "entity", id, name, labels: [], search: "" };
}

test("rank exact IDs and names ahead of prefixes and substrings with natural ties", () => {
  const lamps = [
    leaf("light.porch", "Back lamp"),
    leaf("light.lamp_10", "Lamp 10"),
    leaf("light.lamp_2", "Lamp 2"),
    leaf("light.lamp", "Zigbee lamp"),
    leaf("switch.front", "Lámp"),
  ];
  const find = entitySearch(lamps.values(), () => "");
  assert.deepEqual(find("  lAMP "), [
    lamps[4],
    lamps[2],
    lamps[1],
    lamps[0],
    lamps[3],
  ]);
  assert.deepEqual(find("LIGHT.LAMP"), [lamps[3], lamps[2], lamps[1]]);
  assert.deepEqual(find("   "), [
    lamps[0],
    lamps[4],
    lamps[2],
    lamps[1],
    lamps[3],
  ]);
});

test("combine registry aliases, domain titles, details and fresh readings across words", () => {
  const registry = targetRegistry({
    entities: [{ id: "binary_sensor.door", name: "Door", aliases: ["Entrée"] }],
  });
  const door = inventory(registry, [], {
    "component.binary_sensor.title": "Contact sensor",
  }).entities.get("binary_sensor.door")!;
  door.detail = "Café";
  let state = "Closed";
  const find = entitySearch([door], () => state);
  assert.deepEqual(find("  ENTREE  contact cafe\tclosed"), [door]);
  state = "Open";
  assert.deepEqual(find("entree closed"), []);
  assert.deepEqual(find("open SENSOR.door"), [door]);
});

test("cap broad results only after considering late exact and prefix matches", () => {
  const many = Array.from({ length: 300 }, (_, i) =>
    leaf("light.lamp_" + i, "A lamp " + i),
  );
  const exact = leaf("switch.lamp", "Lamp");
  const prefix = leaf("light.final", "Lamp 9");
  const find = entitySearch([...many, exact, prefix], () => "");
  assert.deepEqual(find(""), many.slice(0, 250));
  assert.deepEqual(find("lamp"), [exact, prefix, ...many.slice(0, 248)]);
  assert.deepEqual(find("light.lamp_299"), [many[299]]);
});
