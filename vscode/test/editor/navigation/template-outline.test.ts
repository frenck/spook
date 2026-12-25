import assert from "node:assert/strict";
import test from "node:test";

import { parseDocument } from "yaml";

import { placeholders } from "../../../src/editor/configuration/tags.ts";
import { templateOutline } from "../../../src/editor/navigation/template-outline.ts";

function parse(text: string) {
  return parseDocument(text, { customTags: placeholders, stringKeys: true });
}

test("keep absolute ranges and source order inside a labeled package template", () => {
  const text = `kitchen:
  template lighting:
    - triggers:
        - trigger: state
          entity_id: light.kitchen
      sensor:
        - name: Light 🌙
          default_entity_id: sensor.night
          state: "{{ 1 }}"
        - unique_id: counter
      actions:
        - action: light.turn_off
    - binary_sensor:
        name: Open
        state: "{{ true }}"
`.replaceAll("\n", "\r\n");
  const items = templateOutline(
    parse(text).getIn(["kitchen", "template lighting"], true),
  );
  assert.deepEqual(
    items.map((i) => i.name),
    ["Triggers", "Sensors", "Actions", "Binary sensors"],
  );
  for (const [i, item] of items.entries()) {
    if (i) assert.ok(items[i - 1].end <= item.start);
    for (const child of item.children) {
      assert.ok(item.start <= child.start && child.end <= item.end);
      assert.equal(
        text.slice(child.selectionStart, child.selectionEnd),
        child.name,
      );
    }
  }
  assert.equal(items[0].children[0].kind, "trigger");
  assert.deepEqual(
    items[1].children.map((i) => i.name),
    ["Light 🌙", "counter"],
  );
  assert.equal(items[1].children[0].detail, "sensor.night");
  assert.equal(items[3].children[0].kind, "entity");
});

test("show blueprint instances and literal labels in template includes", () => {
  const items = templateOutline(
    parse(`- use_blueprint:
    path: example/room.yaml
    input:
      name: hidden
  name: Room
- use_blueprint:
    path: example/weather.yaml
- switch:
    - name: "{{ hidden }}"
      default_entity_id: switch.garage
    - name: !secret hidden
      state: "{{ hidden }}"
`).contents,
  );
  assert.deepEqual(
    items.map((i) => i.name),
    ["Room", "example/weather.yaml", "Switches"],
  );
  assert.equal(items[0].detail, "example/room.yaml");
  assert.deepEqual(
    items[2].children.map((i) => i.name),
    ["switch.garage", "Switch 2"],
  );
  assert.doesNotMatch(JSON.stringify(items), /hidden/);
  assert.equal(
    templateOutline(parse("sensor: {name: Kitchen}").contents)[0].children[0]
      .name,
    "Kitchen",
  );
});

test("do not descend into unrelated mappings, references or arbitrary inputs", () => {
  for (const text of [
    "",
    "!include templates.yaml",
    "sensor: !include sensors.yaml",
    "input: {sensor: {name: hidden}}",
    "- triggers: []\n  actions: []",
    "- &x {other: ignored}\n- *x",
  ]) {
    assert.deepEqual(templateOutline(parse(text).contents), [], text);
  }
});
