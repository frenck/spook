import assert from "node:assert/strict";
import test from "node:test";

import { registryIdentity as lookup } from "../../../../src/editor/navigation/entities/identity.ts";

const id = "binary_sensor.front_door";
const entry = {
  platform: "template",
  config_entry_id: null,
  entity_id: id,
  unique_id: "Upstairs-Front door_2",
  id: "registry-row",
  name: "Private name",
  options: { private: true },
};

test("return only the exact template identity from an extended registry entry", () => {
  assert.deepEqual(registryIdentity(entry, id), {
    domain: "binary_sensor",
    uniqueId: "Upstairs-Front door_2",
  });
});

test("reject another platform or entity and unrelated response shapes", () => {
  for (const response of [
    null,
    [entry],
    Object.create(entry),
    { result: entry },
    { ...entry, platform: "mqtt" },
    { ...entry, platform: "Template" },
    { ...entry, entity_id: "binary_sensor.back_door" },
    { ...entry, entity_id: id.toUpperCase() },
    { ...entry, entity_id: undefined, original_entity_id: id },
  ])
    assert.equal(registryIdentity(response, id), undefined);
});

test("never guess an identity from a registry row ID, name or malformed entity ID", () => {
  for (const unique_id of [undefined, null, "", "  ", 42, true, {}])
    assert.equal(registryIdentity({ ...entry, unique_id }, id), undefined);
  for (const entity_id of [
    "",
    "sensor",
    ".hall",
    "sensor.",
    "x.y.z",
    "Sensor.hall",
    "sensor._hall",
    "sensor.hall__door",
  ])
    assert.equal(
      registryIdentity({ ...entry, entity_id }, entity_id),
      undefined,
    );
});

test("only explicit null config entries identify YAML templates", () => {
  const { config_entry_id, ...partial } = entry;
  assert.equal(config_entry_id, null);
  assert.equal(registryIdentity(partial, id), undefined);
  for (const config_entry_id of ["ui-helper", "", false, undefined])
    assert.equal(
      registryIdentity({ ...entry, config_entry_id }, id),
      undefined,
    );
});

function registryIdentity(response: unknown, id: string) {
  return lookup(response, id, "template");
}
