import assert from "node:assert/strict";
import test from "node:test";

import { targetMismatch } from "../../../../src/editor/validation/capabilities/target.ts";

const cover = {
  id: "cover.study",
  state: "open",
  deviceClass: "blind",
  supportedFeatures: 1,
};
const action = "cover.toggle";
const selector = { entity: [{ domain: ["cover"], supported_features: [3] }] };

test("explain the relevant target constraint without exposing feature masks", () => {
  assert.equal(
    targetMismatch(action, selector, cover),
    "The reported features of “cover.study” do not match the target filter for “cover.toggle”.",
  );
  assert.equal(
    targetMismatch(action, selector, { ...cover, supportedFeatures: 3 }),
    undefined,
  );
  assert.match(
    targetMismatch("light.turn_on", { entity: { domain: "light" } }, cover)!,
    /Choose from Light/,
  );
  const entity = [
    { domain: "light" },
    { domain: "cover", device_class: ["garage"] },
  ];
  assert.match(targetMismatch(action, { entity }, cover)!, /device class/);
  const integration = { entity: { integration: "mqtt" } };
  assert.match(
    targetMismatch(action, integration, cover, {
      id: cover.id,
      search: cover.id,
      integrations: ["demo"],
    })!,
    /integration/,
  );
  assert.equal(targetMismatch(action, integration, cover), undefined);
});

test("skip uncertain, mixed or matching alternatives", () => {
  for (const entity of [
    null,
    [],
    {},
    { device_class: [] },
    [{ domain: "light" }, { domain: "cover" }],
    [{ domain: "light" }, { integration: "mqtt" }],
    [{ device_class: "garage" }, { supported_features: [3] }],
    { domain: "light", capabilities: {} },
  ])
    assert.equal(targetMismatch(action, { entity }, cover), undefined);
  assert.equal(
    targetMismatch(action, selector, {
      ...cover,
      supportedFeatures: undefined,
    }),
    undefined,
  );
});

test("skip indirect calls and targets without a reliable current state", () => {
  assert.equal(
    targetMismatch(
      "light.turn_on",
      { entity: { supported_features: [3] } },
      cover,
    ),
    undefined,
  );
  assert.equal(
    targetMismatch(
      action,
      { ...selector, device: [{ integration: "mqtt" }] },
      cover,
    ),
    undefined,
  );
  assert.equal(
    targetMismatch("homeassistant.toggle", selector, cover),
    undefined,
  );
  for (const state of ["unknown", "unavailable", ""])
    assert.equal(
      targetMismatch(action, selector, { ...cover, state }),
      undefined,
    );
  assert.equal(
    targetMismatch(action, selector, { ...cover, id: "group.covers" }),
    undefined,
  );
  assert.equal(
    targetMismatch(action, selector, cover, {
      id: cover.id,
      search: cover.id,
      disabled: true,
    }),
    undefined,
  );
});
