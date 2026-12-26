import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";

import { entityOptions } from "../../../src/editor/completion/entity-options.ts";
import type { Entity } from "../../../src/editor/home/entities.ts";
import {
  entityFeed,
  followEntities,
} from "../../../src/editor/home/entity-feed.ts";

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

test("numeric attribute names follow compact patches, removals and snapshot replacement", () => {
  const id = "sensor.room";
  const states = new Map<string, Entity | undefined>();
  const update = entityFeed([id], states);
  const names = () => states.get(id)?.numericAttributeNames;
  update({
    a: { [id]: { s: "ok", a: { temperature: "22.75", token: 12345 } } },
  });
  assert.deepEqual(names(), ["temperature"]);
  assert.doesNotMatch(JSON.stringify(states.get(id)), /22\.75|token|12345/);
  update({ c: { [id]: { "+": { s: "off" } } } });
  assert.deepEqual(names(), ["temperature"]);
  update({
    c: {
      [id]: { "+": { a: { temperature: "unknown", current_temperature: 0 } } },
    },
  });
  assert.deepEqual(names(), ["current_temperature"]);
  update({ c: { [id]: { "-": { a: ["current_temperature"] } } } });
  assert.equal(names(), undefined);
  update({ c: { [id]: { "+": { a: { temperature: 19 } } } } });
  assert.deepEqual(names(), ["temperature"]);
  update({ a: { [id]: { s: "ok" } } });
  assert.equal(names(), undefined);
});

test("run counters and target bands follow patches without retaining arbitrary mode text", () => {
  const script = "script.porch";
  const climate = "climate.den";
  const states = new Map<string, Entity | undefined>();
  const update = entityFeed([script, climate], states);
  update({
    a: {
      [script]: { s: "on", a: { mode: "queued", current: 1, max: 5 } },
      [climate]: {
        s: "heat_cool",
        a: { target_temp_low: 18, target_temp_high: 22 },
      },
    },
  });
  update({
    c: {
      [script]: { "+": { a: { current: 0 }, s: "off" } },
      [climate]: { "+": { a: { target_temp_low: 19 } } },
    },
  });
  const runs = states.get(script)?.reading;
  const band = states.get(climate)?.reading;
  assert.ok(runs?.domain === "script" && band?.domain === "climate");
  assert.deepEqual([runs.mode, runs.runs, runs.max], ["queued", 0, 5]);
  assert.deepEqual([band.low, band.high], [19, 22]);
  update({
    c: {
      [script]: {
        "+": { a: { mode: "private", current: null } },
        "-": { a: ["max"] },
      },
      [climate]: {
        "+": { a: { target_temp_low: "private" } },
        "-": { a: ["target_temp_high"] },
      },
    },
  });
  const readings = JSON.stringify(
    [...states.values()].map((entity) => entity?.reading),
  );
  assert.doesNotMatch(readings, /private|mode|runs|max|low|high/);
});

test("a compact change reads only the supplied deltas and ignores unknown IDs", () => {
  const ids = Array.from({ length: 500 }, (_, i) => "sensor.fixture_" + i);
  const target = "sensor.fixture_499";
  const states = new Map<string, Entity | undefined>();
  const update = entityFeed(ids, states);
  update({ a: { [target]: { s: "1" } } });
  assert.equal(states.size, ids.length);
  const reads: PropertyKey[] = [];
  const delta = { "+": { s: "2" } };
  const changes = new Proxy(
    { [target]: delta, "sensor.other": delta },
    {
      get(object, key) {
        reads.push(key);
        return Reflect.get(object, key);
      },
    },
  );
  assert.equal(update({ c: changes, r: [] }), true);
  assert.deepEqual(reads, [target, "sensor.other"]);
  assert.equal(states.get(target)?.state, "2");
  assert.equal(states.has("sensor.other"), false);
  assert.equal(update({ c: { "sensor.fixture_0": delta } }), false);
  assert.equal(states.get("sensor.fixture_0"), undefined);
});

test("removals take precedence over additions and changes in a mixed event", () => {
  const states = new Map<string, Entity | undefined>();
  const update = entityFeed(["light.a", "light.b", "light.c"], states);
  update({ a: { "light.a": { s: "on" }, "light.b": { s: "on" } } });
  const delta = { "+": { s: "off" } };
  update({
    a: { "light.a": { s: "on" }, "light.c": { s: "on" } },
    c: { "light.a": delta, "light.b": delta },
    r: ["light.a", "light.other"],
  });
  assert.equal(states.get("light.a"), undefined);
  assert.equal(states.get("light.b")?.state, "off");
  assert.equal(states.get("light.c")?.state, "on");
  assert.equal(states.has("light.other"), false);
  assert.equal(update({ c: { "light.a": delta } }), false);
});

test("following entities ends for good, also before the home answered", async () => {
  const said: string[] = [];
  const events: ((event: unknown) => void)[] = [];
  const unsubscribe = () => void said.push("unsubscribed");
  let answer = Promise.resolve(unsubscribe);
  const client = {
    subscribe(_type: string, _fields: unknown, on: (event: unknown) => void) {
      events.push(on);
      return answer;
    },
  };
  const follow = (ids: string[]) =>
    followEntities(
      client,
      ids,
      (states) => said.push(states.get("light.hall")?.state ?? "missing"),
      () => said.push("failed"),
    );
  const on = { a: { "light.hall": { s: "on", a: {} } } };

  follow([])();
  assert.equal(events.length, 0, "without IDs it would be the whole home");

  // Stopped while the home still had to answer.
  follow(["light.hall"])();
  events[0](on);
  await setImmediate();
  assert.deepEqual(said.splice(0), ["unsubscribed"]);

  // Stopped twice, after the answer.
  const stop = follow(["light.hall"]);
  events[1](on);
  await setImmediate();
  stop();
  stop();
  events[1](on);
  assert.deepEqual(said.splice(0), ["on", "unsubscribed"]);

  // Refused, once while somebody follows and once after that.
  answer = Promise.reject(new Error("refused"));
  follow(["light.hall"]);
  follow(["light.hall"])();
  await setImmediate();
  assert.deepEqual(said, ["failed"]);
});
