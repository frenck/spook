import assert from "node:assert/strict";
import test from "node:test";

import { entitySearch } from "../../../src/editor/explore/entity-search.ts";
import {
  inventory,
  type Leaf,
} from "../../../src/editor/explore/tree/inventory.ts";
import { targetRegistry } from "../../../src/editor/targets/target-registry.ts";
import { initializeTranslations } from "../../../src/i18n.ts";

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
  assert.deepEqual(find("  lAMP ").results(), [
    lamps[4],
    lamps[2],
    lamps[1],
    lamps[0],
    lamps[3],
  ]);
  assert.deepEqual(find("LIGHT.LAMP").results(), [
    lamps[3],
    lamps[2],
    lamps[1],
  ]);
  assert.deepEqual(find("   ").results(), [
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
  assert.deepEqual(find("  ENTREE  contact cafe\tclosed").results(), [door]);
  state = "Open";
  assert.deepEqual(find("entree closed").results(), []);
  assert.deepEqual(find("open SENSOR.door").results(), [door]);
});

test("cap broad results only after considering late exact and prefix matches", () => {
  const many = Array.from({ length: 300 }, (_, i) =>
    leaf("light.lamp_" + i, "A lamp " + i),
  );
  const exact = leaf("switch.lamp", "Lamp");
  const prefix = leaf("light.final", "Lamp 9");
  const find = entitySearch([...many, exact, prefix], () => "");
  assert.deepEqual(find("").results(), many.slice(0, 250));
  assert.deepEqual(find("lamp").results(), [
    exact,
    prefix,
    ...many.slice(0, 248),
  ]);
  assert.deepEqual(find("light.lamp_299").results(), [many[299]]);
});

test("a full prefix list skips live readings but still promotes a later exact ID", () => {
  const prefixes = Array.from({ length: 251 }, (_, i) =>
    leaf("sensor.desk_" + i, "Desk " + i),
  );
  const other = leaf("sensor.office", "Office");
  const exact = leaf("sensor.desk", "Workstation");
  const find = entitySearch([...prefixes, other, exact], (item) =>
    assert.fail("Unexpected live reading for " + item.id),
  );
  const query = find("sensor.desk");
  const expected = [exact, ...prefixes.slice(0, 249)];
  assert.deepEqual(query.follow, expected);
  assert.deepEqual(query.results(), expected);
});

test("match changing states within a device name or alias without following unrelated entities", () => {
  const registry = targetRegistry({
    entities: [{ id: "light.desk", device_id: "lamp" }, { id: "light.other" }],
    devices: [{ id: "lamp", name: "Reading light", aliases: ["Bookcase"] }],
  });
  const leaves = inventory(registry, []).entities;
  const lamp = leaves.get("light.desk")!;
  let state = "off";
  const find = entitySearch(leaves.values(), () => state);
  assert.deepEqual(find("reading").results(), [lamp]);
  const query = find("bookcase unavailable");
  assert.deepEqual(query.follow, [lamp]);
  assert.deepEqual(query.results(), []);
  state = "unavailable";
  assert.deepEqual(query.results(), [lamp]);
  state = "on";
  assert.deepEqual(query.results(), []);
});

test("localized sorting uses the original names while search ignores accents", () => {
  const lamps = [leaf("light.a", "Åland"), leaf("light.z", "Zebra")];
  function sorted(language: string) {
    initializeTranslations(language, { t: (key: string) => key } as Parameters<
      typeof initializeTranslations
    >[1]);
    const search = entitySearch(lamps, () => "");
    assert.deepEqual(search("aland").results(), [lamps[0]]);
    return search("")
      .results()
      .map((row) => row.name);
  }
  assert.deepEqual(sorted("sv"), ["Zebra", "Åland"]);
  assert.deepEqual(sorted("en"), ["Åland", "Zebra"]);
});

test("a full list says there is more, an exact fit does not", () => {
  const many = Array.from({ length: 251 }, (_, i) =>
    leaf("light.lamp_" + i, "Lamp " + i),
  );
  const last = leaf("light.zebra", "Zebra");
  const ask = (leaves: Leaf[], query: string) =>
    entitySearch(leaves, () => "")(query).more;

  for (const query of ["", "lamp", "light lamp"]) {
    assert.equal(ask(many, query), true, query);
    assert.equal(ask(many.slice(0, 250), query), false, query);
  }
  // What does not match is not more of the same.
  assert.equal(ask([...many.slice(0, 250), last], "light lamp"), false);
  assert.equal(ask(many, "lamp 7"), false);
});
