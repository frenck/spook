import assert from "node:assert/strict";
import test from "node:test";

import { attributeChoices } from "../../../../src/editor/templates/arguments/attributes.ts";

test("device lookups and tests offer the same public metadata", () => {
  const choices = attributeChoices("device_attr");
  assert.deepEqual(attributeChoices("is_device_attr"), choices);
  assert.ok(choices.every(({ description }) => description.trim()));
  const names = new Set(choices.map(({ name }) => name));
  for (const key of [
    "name",
    "name_by_user",
    "model",
    "manufacturer",
    "hw_version",
    "sw_version",
    "area_id",
    "labels",
    "config_entry_id",
  ])
    assert.ok(names.has(key), key);
  for (const key of [
    "serial_number",
    "identifiers",
    "configuration_url",
    "connections",
    "dict_repr",
    "config_entries",
    "config_entries_subentries",
    "primary_config_entry",
  ])
    assert.ok(!names.has(key), key);
});

test("configuration entries offer exactly the attributes allowed in templates", () => {
  assert.deepEqual(
    attributeChoices("config_entry_attr")
      .map(({ name }) => name)
      .sort(),
    [
      "disabled_by",
      "domain",
      "pref_disable_polling",
      "source",
      "state",
      "title",
    ],
  );
});

test("dynamic state fields and unrelated helpers get no static choices", () => {
  for (const name of [
    "state_attr",
    "is_state_attr",
    "device_id",
    "area_attr",
    "is_config_entry_attr",
    "constructor",
  ])
    assert.deepEqual(attributeChoices(name), []);
});
