import assert from "node:assert/strict";
import test from "node:test";
import {
  completionPosition,
  scriptInputsAt,
  actionTarget,
  documentReference,
} from "../../../src/editor/completion/action-position.ts";

import { dashboardCursor } from "../../../src/editor/dashboards/dashboard-position.ts";

function complete(draft: string) {
  const text = draft.replace("|", "");
  const span = completionPosition(text, draft.indexOf("|"));
  if (span)
    return text.slice(0, span.start) + "spook.boo" + text.slice(span.end);
}

test("replace the full action ID and keep quotes, comments and line endings", () => {
  for (const value of ["|", "'|'", '"spook.|boo"', "sp|ook.boo", "spook.|"]) {
    const draft = `actions:\r\n  - action: ${value} # step\r\n`;
    assert.equal(
      complete(draft),
      draft.replace(/[a-z_.]*\|[a-z_.]*/, "spook.boo"),
    );
  }
});

test("legacy and nested action sequences", () => {
  for (const section of [
    "action:\n  service: |",
    "actions:\n  - choose:\n      - sequence:\n          - action: |",
    "actions:\n  - repeat:\n      sequence:\n        - service: |",
    "actions:\n  - parallel:\n      - sequence:\n          - action: |",
    "actions:\n  - then:\n      - action: |",
  ])
    assert.equal(complete(section), section.replace("|", "spook.boo"));
});

test("skip lookalike keys outside action steps", () => {
  for (const section of [
    "triggers:\n  - action: |",
    "actions:\n  - data:\n      action: |",
    "actions:\n  - variables:\n      service: |",
    "actions:\n  - action: light.on # |",
    "actions:\n  - action: '{{ | }}'",
    "actions:\n  - data:\n      message: >\n        action: |",
  ])
    assert.equal(complete(section), undefined);
});

function inspect(
  draft: string,
  resolve:
    typeof completionPosition | typeof dashboardCursor = completionPosition,
) {
  const text = draft.replace("|", "");
  const position = resolve(text, draft.indexOf("|"));
  if (!position) return;
  const { start, end, ...context } = position;
  return { ...context, replaced: text.slice(start, end) };
}

const action = "light.turn_on";
const step = `actions:
  - then:
      - action: ${action}
        data:
          brightness: 128
          `;

test("suggest only missing fields, replacing a whole key without its value", () => {
  for (const [draft, replaced] of [
    ["|", ""],
    ["co|", "co"],
    ["color.t|emp: 15", "color.temp: "],
    ["color-|mode: auto", "color-mode: "],
    ["co|lor_name   : red", "color_name   : "],
    ["co|lor_name:   red", "color_name:   "],
  ]) {
    assert.deepEqual(inspect(step + draft), {
      kind: "field",
      action,
      existing: ["brightness"],
      replaced,
    });
  }
});

test("data values use the field selector, including block lists", () => {
  for (const draft of [
    "color_name: 're|d'",
    'color_name: "re|d"',
    "color_name:\n            - re|d",
  ]) {
    assert.deepEqual(inspect(step + draft), {
      kind: "option",
      action,
      field: "color_name",
      replaced: "red",
    });
  }
});

test("identify state references and preserve action scope for targets", () => {
  for (const draft of [
    "trigger:\n  platform: state\n  entity_id: light.|",
    "conditions:\n  - condition: numeric_state\n    entity_id:\n      - light.|",
    "actions:\n  - condition: state\n    entity_id: light.|",
  ])
    assert.deepEqual(inspect(draft), { kind: "entity", replaced: "light." });
  for (const draft of [
    step + "entity_id: |",
    "actions:\n  - action: light.turn_on\n    target:\n      entity_id:\n        - |",
  ])
    assert.deepEqual(inspect(draft), { kind: "entity", action, replaced: "" });
});

test("avoid unrelated mappings, comments and embedded templates", () => {
  for (const draft of [
    step + "nested:\n            entity_id: |",
    step + "message: >\n            action: |",
    step + "color_name: '{{ | }}'",
    step + "# |",
    "actions:\n  - action: light.turn_on\n    variables:\n      entity_id: |",
    "triggers:\n  - trigger: event\n    entity_id: |",
  ])
    assert.equal(inspect(draft), undefined);
});

test("script sequences use the action context, including nested branches", () => {
  const script = `sequence:
  - choose:
      - sequence:
          - action: light.turn_on
            target:
              entity_id: light.|`;
  assert.deepEqual(inspect(script), {
    kind: "entity",
    action,
    replaced: "light.",
  });
  assert.deepEqual(inspect("sequence:\n  - action: |"), {
    kind: "action",
    replaced: "",
  });
  assert.deepEqual(inspect(step.replace("actions:", "sequence:") + "co|"), {
    kind: "field",
    action,
    existing: ["brightness"],
    replaced: "co",
  });
  for (const key of ["action", "actions"])
    assert.equal(inspect(`${key}: []\n${script}`), undefined);
});

test("definitions follow managed entity references and script calls only", () => {
  function reference(yaml: string) {
    return documentReference(yaml.replace("|", ""), yaml.indexOf("|"));
  }
  assert.equal(
    reference("actions:\n  - action: script.hall|way"),
    "script.hallway",
  );
  assert.equal(
    reference(
      "sequence:\n  - action: automation.trigger\n    target:\n      entity_id: 'automation.ni|ght'",
    ),
    "automation.night",
  );
  assert.equal(
    reference("actions:\n  - action: automation.trig|ger"),
    undefined,
  );
  assert.equal(
    reference(
      "actions:\n  - action: notify.send_message\n    data:\n      message: script.hall|way",
    ),
    undefined,
  );
  assert.equal(reference("alias: script.hal|lway"), undefined);
});

test("dashboard entity suggestions stay within layout slots", () => {
  for (const location of [
    "badges:\n      - ",
    "cards:\n      - type: tile\n        entity: ",
    "cards:\n      - type: entities\n        entities:\n          - ",
    "cards:\n      - type: entities\n        entities:\n          - entity: ",
    "sections:\n      - cards:\n          - type: vertical-stack\n            cards:\n              - type: conditional\n                card:\n                  entity: ",
  ]) {
    const view = `views:\n  - title: Home\n    ${location}`;
    assert.deepEqual(inspect(view + "'light.ha|ll' # name", dashboardCursor), {
      kind: "entity",
      replaced: "light.hall",
    });
    assert.deepEqual(inspect(view + "|", dashboardCursor), {
      kind: "entity",
      replaced: "",
    });
  }
});

test("dashboard suggestions ignore templates, comments and arbitrary custom settings", () => {
  const card = "views:\n  - cards:\n      - type: custom:unfamiliar\n        ";
  for (const draft of [
    card + "entity: '{{ light.| }}'",
    card + "entity: light.hall # |",
    card + "settings:\n          entity: |",
    card + "settings:\n          entities:\n            - |",
    card + "content: >\n          entity: |",
    card + "tap_action:\n          data:\n            entity: |",
    "actions:\n  - action: |",
  ])
    assert.equal(inspect(draft, dashboardCursor), undefined);
});

test("dashboard definitions resolve a script in a card and ignore unrelated settings", () => {
  const text =
    "views:\n  - cards:\n      - type: button\n        entity: script.hall\n        name: script.other";
  assert.equal(
    documentReference(text, text.indexOf("hall"), dashboardCursor),
    "script.hall",
  );
  assert.equal(
    documentReference(text, text.indexOf("other"), dashboardCursor),
    undefined,
  );
});

test("action hovers select a single literal target of the exact step", () => {
  const prefix =
    "sequence:\n  - action: light.turn_on\n    target: {entity_id: light.other}\n  - then:\n      - service: 'light.turn_on'\n        target: ";
  const offset = prefix.lastIndexOf("light.turn_on");
  for (const id of ["light.room", "[light.room]", "'light.room'"])
    assert.equal(
      actionTarget(prefix + "{entity_id: " + id + "}", offset),
      "light.room",
    );
  for (const target of [
    "{entity_id: [light.room, light.other]}",
    "{entity_id: light.room, area_id: bedroom}",
    "{entity_id: light.room, entity_id: light.other}",
    "{entity_id: !secret light.room}",
    "{entity_id: '{{ room }}'}",
    "{entity_id: light.room}\n        data: {device_id: other}",
    "{entity_id: light.room}\n        data: !include more.yaml",
    "{entity_id: light.room}\n        action: light.turn_off",
    "{entity_id: light.room}\n        data: {action: light.turn_on}",
    "*target",
  ]) {
    const text = prefix + target;
    assert.equal(
      actionTarget(text, text.lastIndexOf("light.turn_on")),
      undefined,
      target,
    );
  }
});

test("start script inputs only on an empty mapping with a single target", () => {
  const script =
    "sequence:\n  - action: script.turn_on\n    target: {entity_id: script.lamp}\n    data:\n      variables: ";
  const at = (text: string, suffix = "") =>
    scriptInputsAt(text + suffix, text.length);
  assert.deepEqual(at(script, "  \r\n    enabled: true"), {
    start: script.length - 1,
    end: script.length + 2,
    indent: "        ",
    kind: "field",
    action: "script.turn_on",
    existing: [],
    scriptEntity: "script.lamp",
  });
  for (const suffix of [
    "# note",
    "{}",
    "x",
    "\n        mode: slow",
    "\n        - 1",
    "\n        {{ value }}",
  ])
    assert.equal(at(script, suffix), undefined, suffix);
  for (const id of [
    "[script.lamp, script.other]",
    "!secret script.lamp",
    "light.lamp",
    "'{{ script }}'",
  ])
    assert.equal(at(script.replace("script.lamp", id)), undefined);
  assert.equal(at(script.replace("script.turn_on", "script.lamp")), undefined);
});

test("actions in bare parallel branches keep their own field context", () => {
  const text =
    "actions:\n  - parallel:\n      - - action: light.turn_on\n          data:\n            bri";
  assert.equal(completionPosition(text, text.length)?.kind, "field");
  assert.equal(
    completionPosition(text.replace("parallel", "metadata"), text.length),
    undefined,
  );
});

test("complete action IDs and selector values in flow mappings without consuming delimiters", () => {
  for (const draft of [
    "actions: [{action: |, target: {area_id: hall}}]",
    "sequence: [{alias: Test, service: 'scene.tu|rn_on'}] # keep",
    'actions: {action: "spook.b|oo"}',
  ])
    assert.equal(
      complete(draft),
      draft.replace(/[a-z_.]*\|[a-z_.]*/, "spook.boo"),
    );
  assert.deepEqual(
    inspect(
      "actions: [{action: light.turn_on, data: {brightness: 100, color_name: 're|d'}}]",
    ),
    {
      kind: "option",
      action,
      field: "color_name",
      replaced: "red",
    },
  );
  for (const draft of [
    "actions: [{variables: {action: ligh|t}}]",
    "actions: [{action: light.turn_on}] # {action: ligh|t}",
    "actions: [{action: light.turn_on, data: {message: 'Use {action: ligh|t}'}}]",
    "actions: [{action: '{{ var|iable }}'}]",
  ])
    assert.equal(complete(draft), undefined, draft);
});
