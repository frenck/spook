import assert from "node:assert/strict";
import test from "node:test";

import { entityCatalog } from "../../../../src/editor/home/entities.ts";
import { stateMembers } from "../../../../src/editor/templates/members/states.ts";

const entities = entityCatalog([
  {
    entity_id: "light.hallway",
    state: "on",
    attributes: {
      friendly_name: "Hallway",
      brightness: 213,
      access_token: "private token",
      colorMode: "private mode",
      "a.b": true,
      "a-b": true,
      "2bad": true,
      items: true,
      get: true,
      _hidden: true,
    },
  },
  { entity_id: "light.kitchen", state: "unavailable" },
  { entity_id: "light.2nd_floor", state: "on" },
  { entity_id: "sensor.hallway", state: "private reading" },
  { entity_id: "1invalid.test", state: "on" },
]);

function names(path: string) {
  return stateMembers(path.split("."), entities).map(({ name }) => name);
}

test("complete distinct domains and usable object IDs within each domain", () => {
  assert.deepEqual(names("states"), ["light", "sensor"]);
  assert.deepEqual(names("states.light"), ["hallway", "kitchen"]);
  const [hallway] = stateMembers(["states", "light"], entities);
  assert.equal(hallway.detail, "Hallway");
  assert.equal(hallway.description, "light.hallway");
});

test("offer state properties only for a known entity", () => {
  const fields = names("states.light.hallway");
  for (const field of ["state", "attributes", "last_changed", "entity_id"])
    assert.ok(fields.includes(field));
  assert.ok(!fields.includes("brightness"));
  for (const path of [
    "other.light",
    "states.light.missing",
    "states.light.2nd_floor",
    "states.light.hallway.state",
    "states.light.hallway.attributes.brightness",
    "states.sensor.hallway.attributes",
  ])
    assert.deepEqual(names(path), []);
});

test("complete attribute keys without exposing values or dictionary methods", () => {
  const path = "states.light.hallway.attributes";
  assert.deepEqual(names(path), [
    "friendly_name",
    "brightness",
    "access_token",
    "colorMode",
  ]);
  for (const source of [path, "states.sensor", "states.sensor.hallway"]) {
    const members = stateMembers(source.split("."), entities);
    assert.doesNotMatch(JSON.stringify(members), /private|213/);
  }
});
