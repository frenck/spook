import assert from "node:assert/strict";
import test from "node:test";
import {
  configurationTriggers,
  triggerScope,
} from "../../../src/editor/automations/trigger-groups.ts";
import { triggerLocations } from "../../../src/editor/automations/trigger-navigation.ts";
import { sections } from "../../../src/editor/configuration/sections.ts";

const source = `triggers:
  - trigger: event
    id: door
  - trigger: sun
  - trigger: state
    id: door
conditions:
  - condition: trigger
    id: door
actions:
  - variables:
      flag: '{{ trigger.id in [''door'', ''1''] }}'
      other: >-
        😀 {% if trigger.id != "door" %}yes{% endif %}
`;

test("F12 follows shared and implicit trigger IDs and references include each literal", () => {
  const scopes = [triggerScope(source)];
  const hits = [...source.matchAll(/door/g)].map((m) => m.index);
  assert.deepEqual(
    triggerLocations(scopes, hits[4], "definition")?.map((e) => e.start),
    hits.slice(0, 2),
  );
  assert.deepEqual(
    triggerLocations(scopes, hits[0], "references")?.map((e) => e.start),
    hits.slice(2),
  );
  assert.deepEqual(
    triggerLocations(scopes, hits[3], "all")?.map((e) =>
      source.slice(e.start, e.end),
    ),
    hits.map(() => "door"),
  );
  assert.equal(
    triggerLocations(scopes, source.indexOf("1"), "definition")?.[0].start,
    source.indexOf("sun"),
  );
});

test("linked packages use original offsets and keep identical IDs isolated", () => {
  const text =
    "automation:\n" +
    [source, source]
      .map((s) => "  - " + s.trimEnd().replaceAll("\n", "\n    ") + "\n")
      .join("")
      .replaceAll("\n", "\r\n");
  const scopes = configurationTriggers(sections(text, undefined));
  const result = triggerLocations(scopes, text.lastIndexOf("door"), "all");
  assert.equal(result?.length, 5);
  for (const entry of result!) {
    assert.ok(entry.start > text.lastIndexOf("triggers:"));
    assert.equal(text.slice(entry.start, entry.end), "door");
  }
});

test("ignore shadowed, dynamic and unfinished comparisons", () => {
  for (const value of [
    "{% set trigger = {} %}{{ trigger.id == 'door' }}",
    "{{ trigger.id == 'door' ~ suffix }}",
    "{{ trigger.id == 'door' ",
    "{{ obj.trigger.id == 'door' }}",
    "{# {{ trigger.id == 'door' }} #}",
    "{% raw %}{{ trigger.id == 'door' }}{% endraw %}",
  ]) {
    const text =
      "triggers: [{trigger: event, id: door}]\nactions:\n  - condition: template\n    value_template: >-\n      " +
      value +
      "\n";
    assert.equal(
      triggerLocations(
        [triggerScope(text)],
        text.lastIndexOf("door"),
        "definition",
      ),
      undefined,
      value,
    );
  }
});

test("linked trigger navigation skips secret values without losing literal comparisons", () => {
  const text =
    source +
    `  - action: notify.send_message
    data:
      message: !secret "{{ trigger.id == 'door' }}"
`;
  const scopes = configurationTriggers(sections(text, "automation"));
  const at = source.lastIndexOf("door");
  assert.equal(triggerLocations(scopes, at, "all")?.length, 5);
  assert.equal(
    triggerLocations(scopes, text.lastIndexOf("door"), "definition"),
    undefined,
  );
});

test("with shadows the automation trigger only inside its block", () => {
  const text = `triggers: [{trigger: event, id: door}]
actions:
  - condition: template
    value_template: >-
      {% with other=1, trigger={} %}{{ trigger.id == 'door' }}{% endwith %}
      {% with %}{% set trigger = {} %}{{ trigger.id == 'door' }}{% endwith %}
      {{ trigger.id == 'door' }}
`;
  const scopes = [triggerScope(text)];
  const hits = [...text.matchAll(/door/g)].map((match) => match.index!);
  for (const at of hits.slice(1, 3))
    assert.equal(triggerLocations(scopes, at, "definition"), undefined);
  assert.equal(
    triggerLocations(scopes, hits[3], "definition")?.[0].start,
    hits[0],
  );
});
