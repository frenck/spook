import assert from "node:assert/strict";
import test from "node:test";

import { parse } from "yaml";

import { automationPosition } from "../../../src/editor/completion/platform-position.ts";
import {
  templateBlocks,
  templateFlowAt,
  templateFlows,
} from "../../../src/editor/configuration/template-flows.ts";
import { fakeDocument } from "../../document.ts";

function document(text: string) {
  return fakeDocument(text);
}

test("project only the flow of a template block while retaining UTF-16 offsets across CRLF", () => {
  const text = [
    "# 👻",
    "template:",
    "  - sensor:",
    "      - name: 👻",
    '        state: "{{ action_result }}"',
    "    triggers:",
    "      - trigger: state",
    "        entity_id: light.hall",
    "    unique_id: first",
    "    actions:",
    "      - action: light.turn_on",
    "        data:",
    "          ",
    "  - variables: {x: 2}",
    "    binary_sensor:",
    '      - state: "{{ x }}"',
    "other: []",
  ].join("\r\n");
  const doc = document(text);
  const [first, second] = templateFlows(doc, "root");
  assert.equal(first.start, text.indexOf("  - sensor"));
  assert.equal(first.end, text.indexOf("\r\n  - variables"));
  assert.equal(second.end, text.indexOf("\r\nother:"));
  assert.deepEqual(parse(first.text), {
    triggers: [{ trigger: "state", entity_id: "light.hall" }],
    actions: [{ action: "light.turn_on", data: null }],
  });
  assert.deepEqual(parse(second.text), { variables: { x: 2 } });
  assert.equal(first.kind, "automation");
  assert.equal(first.text.length, first.end - first.start);
  assert.equal(
    first.start + first.text.indexOf("light.turn_on"),
    text.indexOf("light.turn_on"),
  );
  assert.equal(templateFlowAt(doc, "root", first.end), first);
  const field = automationPosition(first.text, first.end - first.start);
  assert.equal(field?.kind, "field");
});

test("recognize single and list blocks in package roots, package maps and template includes", () => {
  for (const [area, text] of [
    [
      "root",
      "homeassistant:\n  packages:\n    hall:\n      template:\n        - trigger: []",
    ],
    ["homeassistant", "packages:\n  hall:\n    template:\n      actions: []"],
    ["package", "template hall:\n  - variables: {}"],
    ["packages", "hall:\n  template:\n    - conditions: []"],
    ["template", "- trigger_variables:\n    lamp: light.lamp"],
    ["template", "actions: []"],
  ]) {
    const doc = document(text);
    const flows = templateFlows(doc, area);
    assert.equal(flows.length, 1, text);
    assert.equal(templateFlowAt(doc, area, text.length), flows[0]);
  }
});

test("scope completion to nested flow fields and blank editing lines", () => {
  const text = `template:
  - trigger_variables:
      lamp: light.hall
    trigger:
      - platform: state
        entity_id: light.room
    condition:
      - condition: state
        state: "on"
    variables:
      flag: true
    action:
      - action: light.turn_on
        data:
          brightness: 24
          co
    sensor:
      - name: Test
        variables:
          inside: 5
        conditions: []
        state: "{{ inside }}"
  - sensor:
      - state: ok`;
  const doc = document(text);
  assert.equal(templateBlocks(doc, "root").length, 2);
  assert.equal(templateFlows(doc, "root").length, 1);
  for (const key of [
    "lamp:",
    "platform:",
    "entity_id:",
    "state:",
    "flag:",
    "brightness:",
    "          co\n",
  ]) {
    const hit = templateFlowAt(
      doc,
      "root",
      text.indexOf(key) + key.trimEnd().length,
    );
    assert.ok(hit, key);
  }
  for (const key of [
    "template:",
    "trigger_variables:",
    "trigger:",
    "condition:",
    "variables:",
    "action:",
    "sensor:",
    "inside:",
    "conditions:",
    "{{ inside }}",
    "ok",
  ])
    assert.equal(
      templateFlowAt(doc, "root", text.indexOf(key) + 1),
      undefined,
      key,
    );
  const blank = "template:\n  - actions:\n      - action: light.turn_on\n    ";
  assert.equal(
    templateFlowAt(document(blank), "root", blank.length),
    undefined,
  );
});

test("skip unrelated, malformed, tagged, shared and conflicting template blocks", () => {
  for (const text of [
    "script:\n  template:\n    triggers: []",
    "template:\n  - use_blueprint: {path: example.yaml}\n    variables: {}",
    "template:\n  - action: []\n    actions: []",
    "template:\n  - trigger: []\n    triggers: []",
    "template:\n  - conditions: []\n    condition: []",
    "template: !include foo.yaml",
    "template: &shared\n  - actions: []",
    "template:\n  - !unknown\n    actions: []",
    "template:\n  - actions: !include actions.yaml",
    "template:\n  - <<: *other\n    variables: {}",
    "template:\n  - triggers: [",
    "template:\n  - actions: []\n    actions: []",
    "template: [{actions: []}]",
    "template:\n  - sensor:\n      - conditions: []",
  ])
    assert.deepEqual(templateFlows(document(text), "root"), [], text);
  for (const area of [
    undefined,
    "scene",
    "fragment",
    "script",
    "automation",
    "dashboard",
  ])
    assert.deepEqual(
      templateFlows(document("template:\n  - actions: []"), area),
      [],
    );
});

test("cache both block and flow projections by document version and owner", () => {
  const doc = document("template:\n  - actions: []");
  const first = templateFlows(doc, "root");
  assert.equal(templateFlows(doc, "root"), first);
  assert.deepEqual(templateFlows(doc, "packages"), []);
  doc.getText = () => "template:\n  - variables: {}";
  doc.version++;
  assert.deepEqual(parse(templateFlows(doc, "root")[0].text), {
    variables: {},
  });
});
