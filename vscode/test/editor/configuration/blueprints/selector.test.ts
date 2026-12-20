import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "yaml";
import { selectorConfig } from "../../../../src/editor/configuration/blueprints/selector.ts";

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

test("device, area and floor candidates can be restricted by member domains", () => {
  for (const kind of ["device", "area", "floor"])
    assert.deepEqual(
      selector(kind + ": {entity: [{domain: [light, switch]}]}"),
      { [kind]: { entity: [{ domain: ["light", "switch"] }] } },
    );
});

test("do not offer unfiltered choices for unsupported or indirect selector constraints", () => {
  for (const text of [
    "area: {reorder: true}",
    "floor: {multiple: true, reorder: true}",
    "label: {entity: {domain: light}}",
    "device: {multiple: 'true'}",
    "device: {filter: {integration: [mqtt]}}",
    "device: {integration: !secret integration}",
    "device: {filter: {model: unknown}}",
    "device: {filter: [{integration: hue}, {manufacturer: unknown}]}",
    "area: {entity: {device_class: motion}}",
    "floor: {device: {integration: mqtt}}",
  ])
    assert.equal(selector(text), undefined, text);
});
