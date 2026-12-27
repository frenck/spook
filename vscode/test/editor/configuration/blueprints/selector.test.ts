import assert from "node:assert/strict";
import test from "node:test";

import { parseDocument } from "yaml";

import { selectorConfig } from "../../../../src/editor/configuration/blueprints/selector.ts";
import { selectorHelp } from "../../../../src/editor/configuration/blueprints/selector-help.ts";

function selector(text: string) {
  const node = parseDocument(text, {
    schema: "failsafe",
    logLevel: "silent",
  }).contents;
  return selectorConfig(node, text);
}

test("registry selectors accept shorthand and multiple selections", () => {
  for (const kind of ["area", "floor", "label", "device"]) {
    assert.deepEqual(selector(kind + ":"), { [kind]: {} });
    assert.deepEqual(selector(kind + ": {multiple: true, read_only: false}"), {
      [kind]: { multiple: true, read_only: false },
    });
  }
  assert.deepEqual(selector("area: {multiple: true, reorder: true}"), {
    area: { multiple: true, reorder: true },
  });
});

test("retain legacy device integration and current filter alternatives", () => {
  assert.deepEqual(selector("device: {integration: mqtt}"), {
    device: { integration: "mqtt" },
  });
  assert.deepEqual(selector("device: {filter: {integration: hue}}"), {
    device: { filter: { integration: "hue" } },
  });
  assert.deepEqual(
    selector(`device:
  multiple: true
  filter:
    - integration: mqtt
    - integration: hue
`),
    {
      device: {
        multiple: true,
        filter: [{ integration: "mqtt" }, { integration: "hue" }],
      },
    },
  );
});

test("member entity filters retain alternatives and their constraints", () => {
  const entity = [
    { domain: ["light", "switch"] },
    { integration: "mqtt", device_class: ["motion", "door"] },
  ];
  for (const kind of ["device", "area", "floor", "target"]) {
    const config = { [kind]: { entity } };
    assert.deepEqual(selector(JSON.stringify(config)), config);
    const help = selectorHelp(kind).find((field) => field.name === "entity");
    assert.match(help!.description, /device class or integration/);
  }
});

test("device filters support model IDs only inside filter mappings", () => {
  const filters = [
    { manufacturer: "Example", model: "Motion" },
    { integration: "mqtt", model_id: "001" },
  ];
  for (const kind of ["device", "area", "floor", "target"]) {
    const key = kind === "device" ? "filter" : "device";
    for (const value of [filters, filters[1]]) {
      const config = { [kind]: { [key]: value } };
      assert.deepEqual(selector(JSON.stringify(config)), config);
    }
    const help = selectorHelp(kind).find((field) => field.name === key);
    assert.match(help!.description, /model_id/);
  }
  const legacy = {
    manufacturer: "Example",
    model: "Motion",
    integration: "mqtt",
  };
  assert.deepEqual(selector(JSON.stringify({ device: legacy })), {
    device: legacy,
  });
  const options = selectorHelp("device");
  assert.deepEqual(
    options
      .filter((field) => field.legacy)
      .map((field) => field.name)
      .sort(),
    Object.keys(legacy).sort(),
  );
  assert.ok(!options.some((field) => field.name === "model_id"));
});

test("each entity filter can constrain one device within its own alternative", () => {
  const filter = [
    { domain: "light", device: { integration: "hue" } },
    { domain: "sensor", device: { model_id: "001" } },
  ];
  const config = { entity: { filter } };
  assert.deepEqual(selector(JSON.stringify(config)), config);
  const help = selectorHelp("entity").find((field) => field.name === "filter");
  assert.match(help!.description, /model_id/);
});

test("do not offer unfiltered choices for unsupported or indirect selector constraints", () => {
  for (const text of [
    "area: {reorder: true}",
    "floor: {multiple: true, reorder: true}",
    "label: {entity: {domain: light}}",
    "device: {multiple: 'true'}",
    "device: {filter: {integration: [mqtt]}}",
    "device: {integration: !secret integration}",
    "device: {model_id: demo}",
    "device: {device: {integration: hue}}",
    "device: {filter: [{integration: hue}, {manufacturer: 42}]}",
    "area: {entity: {device_class: [motion, 1]}}",
    "floor: {device: {model_id: !secret model}}",
    "target: {device: {model: [a, b]}}",
    "area: {entity: {capabilities: {}}}",
    "entity: {device: {model: sensor}}",
    "entity: {filter: {device: [{integration: mqtt}]}}",
    "entity: {filter: {device: {model_id: 123}}}",
    "device: {entity: {device: {model: sensor}}}",
  ])
    assert.equal(selector(text), undefined, text);
});
