import assert from "node:assert/strict";
import test from "node:test";

import { parse } from "yaml";

import { attributePosition } from "../../../../src/editor/dashboards/card-options/attribute.ts";

function find(card: string) {
  const text =
    "title: 👻\r\nviews:\r\n  - cards:\r\n      - " +
    card.replaceAll("\n", "\r\n        ");
  const raw = text.replace("¦", "");
  return { raw, slot: attributePosition(raw, text.indexOf("¦")) };
}

test("attribute positions preserve scalar quotes and use the exact sibling entity", () => {
  for (const [type, field, entity] of [
    ["gauge", "attribute", "sensor.hall"],
    ["entity", "attribute", "light.porch"],
    ["weather-forecast", "secondary_info_attribute", "weather.home"],
    ["tile", "state_content", "climate.office"],
  ]) {
    for (const input of [
      "¦",
      " cu¦rrent",
      " 'cu¦rrent'",
      ' "cu¦',
      " ¦ # comment",
    ]) {
      const { slot, raw } = find(
        `'${field}':${input}\nentity: "${entity}"\ntype: ${type}`,
      );
      assert.ok(slot, input);
      assert.equal(slot.type, type);
      assert.equal(slot.field, field);
      assert.equal(slot.entity, entity);
      assert.deepEqual(slot.existing, []);
      assert.equal(
        raw.slice(slot.start, slot.end),
        input.includes("rrent") ? "current" : input.includes("cu") ? "cu" : "",
      );
      assert.equal(slot.quote, input.match(/['"]/)?.[0] ?? "");
      const edited =
        raw.slice(0, slot.start) +
        slot.prefix +
        "humidity" +
        slot.suffix +
        raw.slice(slot.end);
      assert.equal(parse(edited).views[0].cards[0][field], "humidity");
    }
  }
});

test("tile lists preserve neighboring items while replacing the cursor token", () => {
  for (const list of [
    "[state, 'te¦mp', humidity]",
    "\n  - state\n  - 'te¦mp'\n  - humidity",
    "[state, 'te¦, humidity]",
  ]) {
    const { slot } = find(
      "type: tile\nentity: sensor.room\nstate_content: " + list,
    );
    assert.ok(slot, list);
    assert.deepEqual(slot.existing, ["state", "humidity"]);
    assert.equal(slot.quote, "'");
    assert.equal(slot.suffix, list.includes("mp") ? "" : "'");
  }
  assert.deepEqual(
    find("type: tile\nentity: sensor.room\nstate_content:\n  - ¦").slot
      ?.existing,
    [],
  );
  const nested =
    "views: [{cards: [{type: grid, cards: [{type: tile, entity: light.hall, state_content: [¦]}]}]}]";
  assert.equal(
    attributePosition(nested.replace("¦", ""), nested.indexOf("¦"))?.entity,
    "light.hall",
  );
});

test("skip ambiguous sources, unrelated cards and unsafe lists", () => {
  for (const body of [
    "type: entity\nattribute: ¦",
    "type: entity\nentity: a.b\nentity: c.d\nattribute: ¦",
    "type: entity\nentity: !secret a.b\nattribute: ¦",
    "type: entity\nentity: &e a.b\nattribute: ¦",
    "type: entity\nentity: '{{ some.value }}'\nattribute: ¦",
    "type: entity\nentity: [a.b]\nattribute: ¦",
    "type: gauge\nentity: a.b\nattribute: [¦]",
    "type: gauge\nentity: a.b\nattribute: !secret ¦",
    "type: gauge\nentity: a.b\n# attribute: ¦",
    "type: gauge\nentity: a.b\nattribute: '{{ c¦ }}'",
    "type: sensor\nentity: a.b\nattribute: ¦",
    "type: custom:tile\nentity: a.b\nstate_content: ¦",
    "type: tile\nentity: a.b\nstate_content: &states [¦]",
    "type: tile\nentity: a.b\nstate_content: [!secret state, ¦]",
    "type: tile\nentity: a.b\nstate_content: ['{{ x }}', ¦]",
    "type: tile\nentity: a.b\nstrategy: {}\nstate_content: ¦",
    "type: tile\nentity: a.b\ntap_action:\n  state_content: ¦",
  ])
    assert.equal(find(body).slot, undefined, body);
});
