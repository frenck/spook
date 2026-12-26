import assert from "node:assert/strict";
import test from "node:test";

import type { DocumentKind } from "../../../../src/editor/drafts/draft.ts";
import {
  triggerEntities,
  triggerMembers,
} from "../../../../src/editor/templates/members/trigger.ts";

function members(
  source: string,
  path = "trigger",
  kind: DocumentKind = "automation",
) {
  const offset = source.indexOf("⌖");
  const text = source.replace("⌖", "");
  return new Map(
    triggerMembers(text, offset, kind, path.split(".")).map((item) => [
      item.name,
      item,
    ]),
  );
}

function actions(triggers: string) {
  return `triggers: ${triggers}
actions:
  - delay: "{{ trigger.⌖ }}"`;
}

test("state triggers have nullable states, state context and a watched attribute", () => {
  const text = `trigger:
  platform: state
  entity_id: light.porch
condition: "{{ trigger.⌖ }}"`;
  const root = members(text);
  for (const key of [
    "platform",
    "alias",
    "id",
    "idx",
    "description",
    "entity_id",
    "for",
    "attribute",
  ])
    assert.ok(root.has(key), key);
  assert.match(root.get("from_state")!.description, /none/);
  assert.ok(!root.has("above"));
  for (const path of ["trigger.from_state", "trigger.to_state"]) {
    const fields = members(text, path);
    for (const name of [
      "entity_id",
      "attributes",
      "state",
      "name",
      "last_updated",
      "context",
    ])
      assert.ok(fields.has(name), name);
    assert.ok(members(text, path + ".context").has("user_id"));
    assert.equal(members(text, path + ".attributes").size, 0);
  }
  const numeric = members(
    text.replace("platform: state", "platform: numeric_state"),
  );
  assert.ok(numeric.has("above") && numeric.has("below"));
  assert.ok(!numeric.has("attribute"));
});

test("nested groups merge available members and distinguish event objects from event names", () => {
  const text = actions(
    "[{trigger: event}, {triggers: [{trigger: sun}, {trigger: state}]}, {trigger: mqtt, enabled: false}]",
  );
  const root = members(text);
  assert.match(root.get("to_state")!.detail, /Only for state/);
  assert.match(root.get("event")!.detail, /Only for event, sun/);
  assert.doesNotMatch(root.get("id")!.detail, /Only/);
  assert.ok(!root.has("payload"));
  const event = members(text, "trigger.event");
  assert.match(event.get("data")!.detail, /Only for event$/);
  assert.ok(event.has("event_type"));
  assert.ok(members(text, "trigger.event.context").has("parent_id"));
  assert.equal(members(text, "trigger.event.data").size, 0);
  for (const platform of ["sun", "zone", "calendar", "homeassistant"])
    assert.equal(
      members(actions(`{trigger: ${platform}}`), "trigger.event").size,
      0,
    );
});

test("narrow trigger variables to their own trigger and keep waits out of the action scope", () => {
  const text = `triggers:
  - trigger: event
    event_type: "{{ TYPE }}"
    variables:
      first: "{{ LOCAL }}"
  - trigger: state
actions:
  - wait_for_trigger:
      - trigger: mqtt
        variables:
          second: "{{ WAIT }}"
  - delay: "{{ ACTION }}"`;
  const at = (key: string) => members(text.replace(key, "⌖"));
  assert.equal(at("TYPE").size, 0);
  assert.ok(at("LOCAL").has("event"));
  assert.ok(!at("LOCAL").has("to_state"));
  assert.ok(at("WAIT").has("topic"));
  assert.ok(!at("ACTION").has("topic"));
  assert.ok(at("ACTION").has("to_state"));
});

test("no suggestions outside automation trigger scope or after shadowing", () => {
  const text = actions("{trigger: state}");
  for (const kind of ["script", "dashboard"] as const)
    assert.equal(members(text, "trigger", kind).size, 0);
  for (const path of [
    "wait.trigger",
    "trigger.to_state.state",
    "trigger.event",
    "trigger.constructor",
    "trigger.to_state.context.id",
  ])
    assert.equal(members(text, path).size, 0);
  for (const source of [
    "description: '{{ ⌖ }}'",
    "trigger_variables: {setup: '{{ ⌖ }}'}",
    "use_blueprint: {}\n" + text,
    "variables: {trigger: 1}\n" + text,
    text.replace("  - delay", "  - variables: {trigger: 1}\n  - delay"),
  ])
    assert.equal(members(source).size, 0);
});

test("only offer known payload fields and never interpolate arbitrary trigger text", () => {
  for (const [platform, name] of [
    ["calendar.event_started", "calendar_event"],
    ["time_pattern", "now"],
    ["webhook", "query"],
    ["mqtt", "payload_json"],
    ["conversation", "slots"],
    ["light.turned_on", "to_state"],
  ])
    assert.ok(members(actions(`{trigger: ${platform}}`)).has(name), platform);
  assert.ok(
    members(actions("{trigger: calendar}"), "trigger.calendar_event").has(
      "summary",
    ),
  );
  const unknown = members(
    actions("[{trigger: private.custom}, {trigger: time}]"),
  );
  assert.match(unknown.get("now")!.detail, /Only for time/);
  assert.doesNotMatch(JSON.stringify([...unknown.values()]), /private/);
  assert.equal(
    members(actions("{trigger: private.custom}"), "trigger.to_state").size,
    0,
  );
});

function entities(text: string) {
  return triggerEntities(text.replace("⌖", ""), text.indexOf("⌖"));
}

test("collect only explicit state entities, deduplicating enabled trigger groups", () => {
  assert.deepEqual(
    entities(
      actions(`
  - platform: state
    entity_id: light.hall
  - triggers:
      - trigger: state
        entity_id: [light.hall, "light.porch"]
      - trigger: event
        enabled: false`),
    ),
    ["light.hall", "light.porch"],
  );
  assert.deepEqual(
    entities(`trigger:
  platform: numeric_state
  entity_id: sensor.power
  above: sensor.threshold
condition: "{{ trigger.from_state.attributes.⌖ }}"`),
    ["sensor.power"],
  );
});

test("reject partial, indirect, ambiguous and non-state sources", () => {
  const valid = "{trigger: state, entity_id: light.hall}";
  for (const other of [
    "{trigger: numeric_state, entity_id: sensor.power}",
    "{trigger: event}",
    "{trigger: state, entity_id: ['light.a', '{{ room }}']}",
    "{trigger: state, entity_id: light.hall, enabled: '{{ active }}'}",
    "{trigger: state, entity_id: []}",
    "{trigger: state, entity_id: light.hall, target: {area_id: kitchen}}",
    "{trigger: state, platform: state, entity_id: light.hall}",
    "{trigger: state, entity_id: light.hall, entity_id: light.other}",
    "{trigger: state, entity_id: !input light.hall}",
    "{trigger: state, entity_id: all}",
    "!include more.yaml",
    "*other",
  ])
    assert.deepEqual(entities(actions(`[${valid}, ${other}]`)), [], other);
  const text = actions(valid);
  for (const prefix of [
    "sequence: []",
    "trigger: []",
    "use_blueprint: {}",
    "variables: {trigger: 1}",
  ])
    assert.deepEqual(entities(prefix + "\n" + text), []);
});

test("respect trigger-local scope and exclude waits and shadowing declarations", () => {
  const text = `triggers:
  - trigger: state
    entity_id: light.hall
    variables:
      first: "{{ LOCAL }}"
  - trigger: numeric_state
    entity_id: sensor.power
    variables:
      trigger: 42
      next: "{{ HIDDEN }}"
actions:
  - wait_for_trigger:
      - trigger: state
        entity_id: light.porch
        variables:
          value: "{{ WAIT }}"
  - delay: "{{ ACTION }}"`;
  const at = (key: string) => entities(text.replace(key, "⌖"));
  assert.deepEqual(at("LOCAL"), ["light.hall"]);
  for (const key of ["HIDDEN", "WAIT", "ACTION"]) assert.deepEqual(at(key), []);
});
