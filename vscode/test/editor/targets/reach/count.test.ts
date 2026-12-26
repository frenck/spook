import assert from "node:assert/strict";
import test from "node:test";

import { targetCounter } from "../../../../src/editor/targets/reach/count.ts";
import { countWords } from "../../../../src/editor/targets/reach/words.ts";
import { targetReferences } from "../../../../src/editor/targets/target-references.ts";
import { home, house } from "./home.ts";

type Scope = "action" | "trigger" | "condition";

const step = (target: string, name = "light.turn_off", scope?: Scope) =>
  scope === "trigger"
    ? `triggers:\n  - trigger: ${name}\n    target: {${target}}\n`
    : scope === "condition"
      ? `conditions:\n  - condition: ${name}\n    target: {${target}}\n`
      : `actions:\n  - action: ${name}\n    target: {${target}}\n`;

// Every number in a document, with what it stands behind.
async function numbers(text: string, { data } = home()) {
  const references = targetReferences(text, "automation");
  const counter = await targetCounter(data, references);
  assert.ok(counter);
  return references.map((reference) => {
    const reached = counter.count(reference);
    return [reference.id, reached && countWords(reached)];
  });
}
const number = async (...args: Parameters<typeof step>) =>
  (await numbers(step(...args)))[0][1];

test("an area counts the lights a light action gets to", async () => {
  // Not the hidden one, the setting, or the one that is in the kitchen.
  assert.equal(await number("area_id: living_room"), "3 lights");
  assert.equal(await number("area_id: kitchen"), "1 light");
});

test("a floor, a label and a device count the same way", async () => {
  assert.equal(await number("floor_id: ground"), "4 lights");
  assert.equal(await number("device_id: lamp"), "3 lights");
  assert.equal(
    await number("device_id: strip", "switch.turn_off"),
    "2 switches",
  );
});

test("a light with a label, on a device with that label, counts once", async () => {
  assert.equal(await number("label_id: evening"), "3 lights");
});

test("a label on a setting means that setting", async () => {
  assert.equal(await number("label_id: cosy"), "2 lights");
});

test("a group of lights is one light", async () => {
  const only = {
    ...house,
    entities: house.entities.filter(({ id }) => id === "light.all"),
  };
  assert.deepEqual(await numbers(step("area_id: living_room"), home(only)), [
    ["living_room", "1 light"],
  ]);
});

test("nothing there is not the same as nothing this step can use", async () => {
  assert.equal(await number("area_id: attic"), "no lights here");
  assert.equal(await number("floor_id: cellar"), "no lights here");
  assert.equal(await number("label_id: unused"), "no lights here");
  assert.equal(
    await number("area_id: kitchen", "motion.detected", "trigger"),
    "nothing here for this step",
  );
});

test("what the home does not know has no number", async () => {
  assert.equal(await number("area_id: gone"), undefined);
  assert.equal(
    await number("area_id: living_room", "light.unknown"),
    undefined,
  );
  assert.equal(await number("area_id: living_room", "custom.quiet"), undefined);
  assert.equal(
    await number("area_id: living_room", "custom.by_device"),
    undefined,
  );
  const partial = home({ ...house, entities: undefined });
  assert.deepEqual(await numbers(step("area_id: living_room"), partial), [
    ["living_room", undefined],
  ]);
});

test("different kinds are entities, and an action only counts what it passes on to", async () => {
  assert.equal(
    await number("area_id: living_room", "homeassistant.turn_off"),
    "4 entities",
  );
  assert.equal(
    await number("area_id: shed", "homeassistant.turn_off"),
    "no entities here",
  );
});

test("triggers and conditions count what they look at", async () => {
  assert.equal(
    await number("area_id: living_room", "motion.detected", "trigger"),
    "1 binary sensor",
  );
  // A battery is a diagnostic, and this one asks for those.
  assert.equal(
    await number("area_id: living_room", "battery.became_low", "trigger"),
    "1 binary sensor",
  );
  assert.equal(
    await number("area_id: living_room", "motion.detected", "condition"),
    "1 binary sensor",
  );
});

test("each line has its own number, and an entity has none", async () => {
  const text = `actions:
  - choose:
      - conditions: []
        sequence:
          - action: light.turn_off
            target:
              entity_id: light.lamp
              area_id:
                - living_room
                - attic
                - "{{ room }}"
`;
  assert.deepEqual(await numbers(text), [
    ["light.lamp", undefined],
    ["living_room", "3 lights"],
    ["attic", "no lights here"],
  ]);
});

test("what a target leaves out again does not count", async () => {
  const less = async (exclude: string) =>
    number(`area_id: living_room, exclude: {${exclude}}`);
  assert.equal(await less("entity_id: light.lamp"), "2 lights");
  assert.equal(await less("device_id: lamp"), "1 light");
  // A group takes its members along.
  assert.equal(await less("entity_id: light.all"), "no lights here");
  assert.equal(await less("area_id: gone"), "3 lights");
  // Nobody knows what is in there.
  assert.equal(await less("entity_id: '{{ lamp }}'"), undefined);
  assert.equal(await less("label_id: ['{{ mood }}']"), undefined);
});

test("what is left out has no number of its own", async () => {
  const text = step("area_id: living_room, exclude: {area_id: kitchen}");
  assert.deepEqual(await numbers(text), [
    ["living_room", "3 lights"],
    ["kitchen", undefined],
  ]);
});

test("an input of a blueprint is not a target", async () => {
  const text = `blueprint: {name: Off, domain: automation}
${step("area_id: !input room")}`;
  assert.deepEqual(targetReferences(text, "automation"), []);
});

test("a device in a step of its own is not a target either", async () => {
  const text = `triggers:
  - trigger: device
    device_id: lamp
    domain: light
    type: turned_on
`;
  assert.deepEqual(await numbers(text), [["lamp", undefined]]);
});

test("hundreds of targets ask the home once, and states only when they matter", async () => {
  const entities = Array.from({ length: 5000 }, (_, index) => ({
    id: "light.lamp_" + index,
    area_id: "area_" + (index % 300),
  }));
  const areas = Array.from({ length: 300 }, (_, index) => ({
    id: "area_" + index,
  }));
  const large = home({ ...house, entities, areas });
  const text =
    "actions:\n" +
    areas
      .map(({ id }) => `  - {action: light.turn_off, target: {area_id: ${id}}}`)
      .join("\n");
  const counted = await numbers(text, large);
  assert.equal(counted.length, 300);
  assert.equal(counted[0][1], "17 lights");
  assert.deepEqual(large.requests.sort(), [
    "get_services",
    "spook/editor/target_registry",
  ]);

  const asks = home();
  await numbers(step("area_id: shed", "motion.detected", "trigger"), asks);
  assert.equal(asks.requests.filter((type) => type === "get_states").length, 1);
});

test("one entity nobody can tell about leaves no number", async () => {
  const cover = (attributes?: object) => {
    const own = home({
      ...house,
      entities: [{ id: "cover.blind", area_id: "shed" }],
    });
    own.answers.get_states = attributes
      ? [{ entity_id: "cover.blind", state: "open", attributes }]
      : [];
    return numbers(step("area_id: shed", "cover.open_cover_tilt"), own);
  };
  assert.deepEqual(await cover({ supported_features: 31 }), [
    ["shed", "1 cover"],
  ]);
  assert.deepEqual(await cover({ supported_features: 3 }), [
    ["shed", "nothing here for this step"],
  ]);
  assert.deepEqual(await cover(), [["shed", undefined]]);
});
