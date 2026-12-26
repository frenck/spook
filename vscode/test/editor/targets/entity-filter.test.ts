import assert from "node:assert/strict";
import test from "node:test";

import {
  entityMatch,
  fieldMatch,
} from "../../../src/editor/targets/entity-filter.ts";

const cover = {
  id: "cover.study",
  state: "open",
  deviceClass: "blind",
  supportedFeatures: 5,
};
const entry = { id: cover.id, search: cover.id, integrations: ["mqtt"] };

test("service targets keep domain, device class and integration in the same branch", () => {
  const entity = [
    { domain: ["cover"], device_class: ["shade", "shutter"] },
    { domain: "switch", integration: "mqtt" },
  ];
  assert.equal(entityMatch({ entity }, cover, entry), "no");
  assert.equal(entityMatch({ entity }, cover), "no");
  const blind = {
    domain: ["cover"],
    device_class: ["blind"],
    integration: "mqtt",
  };
  assert.equal(
    entityMatch({ entity: [...entity, blind] }, cover, entry),
    "yes",
  );
  assert.equal(
    entityMatch({ entity: blind }, cover, { ...entry, integrations: ["demo"] }),
    "no",
  );
  assert.equal(entityMatch({ entity: blind }, cover), "unknown");
  assert.equal(
    entityMatch({ entity: blind }, cover, { ...entry, id: "cover.other" }),
    "unknown",
  );
});

test("each supported feature mask requires all bits and masks are alternatives", () => {
  // Home Assistant exports cover.toggle as one combined OPEN and CLOSE mask.
  const toggle = { entity: [{ domain: ["cover"], supported_features: [3] }] };
  assert.equal(entityMatch(toggle, cover), "no");
  assert.equal(entityMatch(toggle, { ...cover, supportedFeatures: 0 }), "no");
  assert.equal(entityMatch(toggle, { ...cover, supportedFeatures: 7 }), "yes");
  assert.equal(
    entityMatch(toggle, { ...cover, supportedFeatures: undefined }),
    "unknown",
  );
  const selector = { entity: { filter: [{ supported_features: [3, 5] }] } };
  assert.equal(entityMatch(selector, cover), "yes");
  assert.equal(
    entityMatch({ entity: { supported_features: [2 ** 32 + 1] } }, cover),
    "no",
  );
});

test("entity selectors apply shared settings to all filter alternatives", () => {
  const entity = {
    multiple: true,
    reorder: true,
    domain: "cover",
    filter: [{ integration: "zha" }, { device_class: "blind" }],
  };
  assert.equal(entityMatch({ entity }, cover), "yes");
  for (const constraint of [
    { domain: "switch" },
    { include_entities: ["cover.hall"] },
    { exclude_entities: ["cover.study"] },
  ])
    assert.equal(
      entityMatch({ entity: { ...entity, ...constraint } }, cover),
      "no",
    );
  assert.equal(
    entityMatch({ entity: { filter: { domain: "cover" } } }, cover),
    "yes",
  );
});

test("incomplete evidence and unrecognized alternatives keep candidates available", () => {
  const state = { id: "cover.study", state: "unavailable" };
  for (const filter of [
    null,
    false,
    { device_class: ["blind"] },
    { integration: "mqtt" },
    { capabilities: { modes: ["on"] } },
    { domain: [] },
    { domain: "*" },
    { domain: ["light", null] },
  ]) {
    assert.equal(
      entityMatch({ entity: [{ domain: "light" }, filter] }, state),
      "unknown",
    );
  }
  for (const supported_features of [
    [],
    [0],
    [-1],
    [1.5],
    [2 ** 53],
    ["OPEN"],
    3,
  ])
    assert.equal(
      entityMatch({ entity: { supported_features } }, cover),
      "unknown",
    );
  for (const target of [
    undefined,
    {},
    { entity: [] },
    { entity: { filter: null } },
  ])
    assert.equal(entityMatch(target, cover), "unknown");
});

test("action fields match supported features and any advertised color mode", () => {
  const light = {
    id: "light.desk",
    state: "off",
    supportedFeatures: 36,
    colorModes: ["color_temp", "xy"],
  };
  const transition = { supported_features: [32] };
  assert.equal(fieldMatch(transition, light), "yes");
  assert.equal(
    fieldMatch(transition, { ...light, supportedFeatures: 4 }),
    "no",
  );
  assert.equal(
    fieldMatch(transition, { ...light, supportedFeatures: 0 }),
    "no",
  );

  // Home Assistant can convert RGB input to a supported color model.
  const rgb = {
    attribute: { supported_color_modes: ["hs", "xy", "rgb", "rgbw", "rgbww"] },
  };
  assert.equal(fieldMatch(rgb, light), "yes");
  assert.equal(fieldMatch(rgb, { ...light, colorModes: ["color_temp"] }), "no");
  assert.equal(
    fieldMatch(rgb, { ...light, colorModes: ["unknown"] }),
    "unknown",
  );
  assert.equal(fieldMatch(rgb, { ...light, colorModes: [] }), "unknown");
});

test("incomplete or unsupported field filters cannot exclude a field", () => {
  const state = { id: "light.desk", state: "unavailable" };
  const attribute = { supported_color_modes: ["rgb"] };
  assert.equal(fieldMatch({ attribute }, state), "unknown");
  assert.equal(fieldMatch({ supported_features: [32] }, state), "unknown");
  const light = { ...state, supportedFeatures: 0, colorModes: ["onoff"] };
  for (const filter of [
    undefined,
    {},
    { supported_features: ["transition"] },
    { attribute, supported_features: [32] },
    { attribute: { ...attribute, other: ["foo"] } },
    { attribute: { supported_color_modes: "rgb" } },
    { attribute: { supported_color_modes: ["rgb", null] } },
    { attribute: { modes: ["rgb"] } },
  ])
    assert.equal(fieldMatch(filter, light), "unknown");
});
