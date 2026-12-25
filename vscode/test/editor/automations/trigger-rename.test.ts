import assert from "node:assert/strict";
import test from "node:test";

import { parse } from "yaml";

import {
  configurationTriggers,
  triggerAt,
} from "../../../src/editor/automations/trigger-groups.ts";
import {
  planTriggerRename,
  triggerIdText,
} from "../../../src/editor/automations/trigger-rename.ts";
import { sections } from "../../../src/editor/configuration/sections.ts";

const source = `alias: motion 🌙
triggers:
  - trigger: state
    id: motion # first
  - trigger: event
    id: 'motion'
  - trigger: state
    id: other
conditions:
  - condition: trigger
    id: ["motion", other]
actions:
  - choose:
      - conditions:
          - condition: trigger
            id: motion
        sequence:
          - action: demo.notify
            data:
              id: motion
              message: "{{ trigger.entity_id }}"
`;

test("rename a group from a nested condition without changing unrelated values", () => {
  const text = source.replaceAll("\n", "\r\n");
  const edits = planTriggerRename(text, text.indexOf('motion",'), "evening");
  assert.equal(edits.length, 4);
  const updated = edits
    .reverse()
    .reduce((s, e) => s.slice(0, e.start) + e.text + s.slice(e.end), text);
  assert.equal(
    updated,
    text
      .replace("motion #", "evening #")
      .replace("'motion'", "'evening'")
      .replace('"motion"', '"evening"')
      .replace("id: motion\r\n", "id: evening\r\n"),
  );
});

test("preserve quotes and keep YAML-sensitive IDs as strings", () => {
  for (const original of ["motion", "'motion'", '"motion"']) {
    for (const name of [
      "0",
      "yes",
      "null",
      "it's dark",
      'room "A"',
      "a: #b",
      "🌙",
    ]) {
      const value = triggerIdText(original, name);
      assert.equal(parse("id: " + value).id, name);
      if (original !== "motion") assert.equal(value[0], original[0]);
    }
  }
});

test("reject implicit, unresolved and colliding IDs and invalid replacements", () => {
  const text = source.replace("id: other", "alias: Other");
  const offset = text.indexOf("motion #");
  for (const name of [
    "",
    "  ",
    " spaced",
    "line\nbreak",
    "{{ unsafe }}",
    "2",
    "other",
  ])
    assert.throws(() => planTriggerRename(text, offset, name));
  assert.throws(
    () =>
      planTriggerRename(
        text,
        text.indexOf("state", text.indexOf("'motion'")),
        "new",
      ),
    /explicit/,
  );
  assert.throws(
    () => planTriggerRename(text, text.indexOf("other]"), "new"),
    /defines/,
  );
  assert.throws(() => planTriggerRename(text, 0, "new"), /cursor/);
  assert.deepEqual(planTriggerRename(text, offset, "motion"), []);
});

test("decline trigger ID references hidden in decoded templates and ignore comments", () => {
  for (const expression of [
    "{{ trigger.id }}",
    "{{ trigger['id'] }}",
    "{% if trigger.get('id') %}",
    "{{ trigger[key] }}",
    "{{ helper(trigger) }}",
  ]) {
    const text = source.replace(
      '"{{ trigger.entity_id }}"',
      JSON.stringify(expression),
    );
    assert.throws(
      () => planTriggerRename(text, text.indexOf("motion #"), "new"),
      /trigger\.id/,
    );
  }
  assert.equal(
    planTriggerRename(
      source + "# {{ trigger.id }}",
      source.indexOf("motion #"),
      "new",
    ).length,
    4,
  );
});

test("a rename cannot skip ambiguous condition IDs", () => {
  for (const id of ["true", "1.5", JSON.stringify("{{ value }}")]) {
    const draft = source.replace('"motion", other', '"motion", ' + id);
    assert.throws(
      () => planTriggerRename(draft, draft.indexOf("motion #"), "new"),
      /trigger condition/,
    );
  }
});

test("rename only the selected automation in an included list", () => {
  const row = `- triggers: [{trigger: state, id: motion}]
  conditions: [{condition: trigger, id: 'motion'}]\r\n`;
  const text = row + row;
  const offset = text.lastIndexOf("motion");
  const match = triggerAt(
    configurationTriggers(sections(text, "automation")),
    offset,
  );
  assert.ok(match);
  const { start, text: section } = match.scope;
  const edits = planTriggerRename(section, offset, "door", start);
  let result = text;
  for (const edit of edits.reverse())
    result = result.slice(0, edit.start) + edit.text + result.slice(edit.end);
  assert.equal(result, row + row.replaceAll("motion", "door"));
});
