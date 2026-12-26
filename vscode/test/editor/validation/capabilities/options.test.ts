import assert from "node:assert/strict";
import test from "node:test";

import { parse } from "yaml";

import { entityOptions } from "../../../../src/editor/completion/entity-options.ts";
import {
  type Entity,
  entityCatalog,
} from "../../../../src/editor/home/entities.ts";
import { entityFeed } from "../../../../src/editor/home/entity-feed.ts";
import { optionProblem } from "../../../../src/editor/validation/capabilities/options.ts";

function target(id: string, attributes: Record<string, unknown>, state = "on") {
  return entityCatalog([{ entity_id: id, state, attributes }])[0];
}

function select(text: string, entities: Entity[], quote = "") {
  return optionProblem(
    "select.select_option",
    "option",
    { text, quote },
    entities,
  );
}

test("correct only to values shared by all selected targets with the exact advertised case", () => {
  const first = target("select.first", { options: ["Day", "Dawn", "Night"] });
  const second = target("select.second", { options: ["Dawn", "Moon"] });
  assert.equal(select("Dawn", [first, second]), undefined);
  const issue = select("Dwan", [first, second]);
  assert.ok(issue);
  assert.match(issue.message, /2 selected entities.*Dwan.*Dawn/);
  assert.deepEqual(issue.replacements, ["Dawn"]);
  assert.deepEqual(select("dAWn", [first, second])?.replacements, ["Dawn"]);
  const partial = select("Day", [first, second]);
  assert.ok(partial);
  assert.match(partial.message, /select\.second/);
  assert.deepEqual(partial.replacements, []);
  const many = target("select.many", {
    options: ["Cat", "Rat", "Bat", "Hat", "Flat"],
  });
  assert.deepEqual(select("Mat", [many])?.replacements, ["Cat", "Rat", "Bat"]);
});

test("offer complete YAML strings including embedded quotes and reserved scalars", () => {
  for (const [text, expected, quote] of [
    ["Dont", "Don't", "'"],
    ["A B", 'A "B', '"'],
    ["HDM 1", "HDMI 1", ""],
    ["of", "off", ""],
    ["nul", "null", ""],
    ["yY", "y", ""],
    ["12", "123", "'"],
  ]) {
    const entity = target("select.hall", { options: [expected] });
    const result = select(text, [entity], quote);
    assert.ok(result, expected);
    const [scalar] = result.replacements;
    assert.equal(parse(scalar, { version: "1.1" }), expected);
    if (quote) assert.ok(scalar.startsWith(quote) && scalar.endsWith(quote));
  }
});

test("skip ambiguous, incomplete, dynamic and unavailable evidence", () => {
  const hall = target("select.hall", { options: ["Night"] });
  for (const entities of [
    [],
    [hall, hall],
    [hall, { ...hall, id: "select.wall", state: "unknown" }],
    [{ ...hall, state: "unavailable" }],
    [{ ...hall, id: "input_select.hall" }],
    [hall, target("select.wall", { options: ["Day"] })],
    [target("select.wall", {})],
    [target("select.wall", { options: [] })],
    [target("select.wall", { options: ["Night", false] })],
    [target("select.wall", { options: ["Night", "{{ value }}"] })],
    [target("select.wall", { options: [...Array(256).fill("Night"), "Nigt"] })],
  ])
    assert.equal(select("Nigt", entities), undefined);
  for (const text of ["", "  ", "{{ choice }}", "[[[ value ]]]", "Day\nNight"])
    assert.equal(select(text, [hall]), undefined);
  assert.equal(select("Nigt", [hall], "|"), undefined);
});

test("custom effects and media inputs receive only close typo advice", () => {
  for (const [action, field, key] of [
    ["light.turn_on", "effect", "effect_list"],
    ["media_player.select_source", "source", "source_list"],
    ["media_player.select_sound_mode", "sound_mode", "sound_mode_list"],
  ]) {
    const entity = target(action.split(".")[0] + ".hall", {
      [key]: ["Cinema", "Soft", "HDMI 2"],
    });
    const check = (text: string) =>
      optionProblem(action, field, { text, quote: "'" }, [entity]);
    for (const value of [
      "Cinema",
      "cinema",
      "Custom integration value",
      "off",
      "HDMI 3",
    ])
      assert.equal(check(value), undefined);
    const issue = check("Cinem");
    assert.ok(issue);
    assert.match(issue.message, /does not list/);
    assert.deepEqual(issue.replacements, ["'Cinema'"]);
  }
});

test("live partial lists can suggest choices but cannot rule out other values", () => {
  const id = "climate.hall";
  const states = new Map<string, Entity | undefined>();
  const update = entityFeed([id], states);
  const check = () =>
    optionProblem(
      "climate.set_fan_mode",
      "fan_mode",
      { text: "Hig", quote: "" },
      [states.get(id)!],
    );
  update({
    a: {
      [id]: {
        s: "heat",
        a: { fan_modes: ["High", null], preset_modes: ["Eco"] },
      },
    },
  });
  assert.deepEqual(
    entityOptions("climate.set_fan_mode", "fan_mode", states.get(id)!),
    ["High"],
  );
  assert.equal(check(), undefined);
  update({ c: { [id]: { "+": { s: "cool" } } } });
  assert.equal(check(), undefined);
  assert.deepEqual(
    optionProblem(
      "climate.set_preset_mode",
      "preset_mode",
      { text: "Ecoo", quote: "" },
      [states.get(id)!],
    )?.replacements,
    ["Eco"],
  );
  update({ c: { [id]: { "+": { a: { fan_modes: ["High"] } } } } });
  assert.deepEqual(check()?.replacements, ["High"]);
  update({
    c: {
      [id]: { "+": { a: { fan_modes: [...Array(256).fill("High"), "Hig"] } } },
    },
  });
  assert.equal(check(), undefined);
  update({ c: { [id]: { "-": { a: ["fan_modes"] } } } });
  assert.equal(states.get(id)?.incompleteOptions, undefined);
});
