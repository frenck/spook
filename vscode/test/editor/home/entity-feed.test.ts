import assert from "node:assert/strict";
import test from "node:test";
import { entityFeed } from "../../../src/editor/home/entity-feed.ts";
import type { Entity } from "../../../src/editor/home/entities.ts";
import { entityOptions } from "../../../src/editor/completion/entity-options.ts";

test("device choices and feature masks follow partial updates and standalone removals", () => {
  const id = "light.hall";
  const states = new Map<string, Entity | undefined>();
  const update = entityFeed([id], states);
  const effects = () =>
    entityOptions("light.turn_on", "effect", states.get(id)!);
  const list = ["Pulse", "Pulse", "Rainbow", "bad\nname"];
  update({
    a: {
      [id]: {
        s: "on",
        a: {
          effect_list: list,
          supported_features: 4,
          source_list: ["private"],
        },
      },
    },
  });
  list.push("late");
  assert.deepEqual(effects(), ["Pulse", "Rainbow"]);
  assert.equal(states.get(id)?.supportedFeatures, 4);
  assert.doesNotMatch(JSON.stringify(states.get(id)), /private/);

  update({ c: { [id]: { "+": { s: "off", a: { supported_features: 0 } } } } });
  assert.equal(states.get(id)?.supportedFeatures, 0);
  assert.deepEqual(effects(), ["Pulse", "Rainbow"]);
  update({ c: { [id]: { "+": { a: { effect_list: ["Flash"] } } } } });
  assert.deepEqual(effects(), ["Flash"]);
  update({
    c: { [id]: { "-": { a: ["effect_list", "supported_features"] } } },
  });
  assert.equal(states.get(id)?.state, "off");
  assert.equal(states.get(id)?.supportedFeatures, undefined);
  assert.deepEqual(effects(), []);
});

test("a malformed update clears obsolete select choices", () => {
  const id = "input_select.hall";
  const states = new Map<string, Entity | undefined>();
  const update = entityFeed([id], states);
  update({ a: { [id]: { s: "Day", a: { options: ["Day", "Night"] } } } });
  assert.deepEqual(states.get(id)?.options, ["Day", "Night"]);
  update({ c: { [id]: { "+": { a: { options: "invalid" } } } } });
  assert.equal(states.get(id)?.options, undefined);
});

test("light color modes update and disappear independently of the effect list", () => {
  const id = "light.hall";
  const states = new Map<string, Entity | undefined>();
  const update = entityFeed([id], states);
  update({
    a: {
      [id]: {
        s: "off",
        a: { supported_color_modes: ["rgb"], effect_list: ["Flash"] },
      },
    },
  });
  assert.deepEqual(states.get(id)?.colorModes, ["rgb"]);
  update({
    c: { [id]: { "+": { a: { supported_color_modes: ["xy", null, "xy"] } } } },
  });
  assert.deepEqual(states.get(id)?.colorModes, ["xy"]);
  update({ c: { [id]: { "-": { a: ["supported_color_modes"] } } } });
  assert.equal(states.get(id)?.colorModes, undefined);
  assert.deepEqual(states.get(id)?.actionOptions, { effect_list: ["Flash"] });
});

test("live helper ownership requires an explicit editable boolean", () => {
  const id = "input_boolean.porch";
  const states = new Map<string, Entity | undefined>();
  const update = entityFeed([id], states);
  const editable = () => states.get(id)?.editable;
  update({ a: { [id]: { s: "on", a: { editable: false } } } });
  assert.equal(editable(), false);
  update({ c: { [id]: { "+": { s: "off" } } } });
  assert.equal(editable(), false);
  update({ c: { [id]: { "+": { a: { editable: true } } } } });
  assert.equal(editable(), true);
  update({ c: { [id]: { "+": { a: { editable: "false" } } } } });
  assert.equal(editable(), undefined);
  update({ c: { [id]: { "+": { a: { editable: false } } } } });
  update({ c: { [id]: { "-": { a: ["editable"] } } } });
  assert.equal(editable(), undefined);
});
