import assert from "node:assert/strict";
import test from "node:test";

import { sections } from "../../../src/editor/configuration/sections.ts";
import { parseDraft } from "../../../src/editor/drafts/draft.ts";
import {
  configurationTargets,
  targetReferences,
} from "../../../src/editor/targets/target-references.ts";
import {
  repairEdits,
  repairOptions,
} from "../../../src/editor/targets/target-repairs.ts";

const source =
  "sequence:\n  - action: light.turn_on\n    target:\n      entity_id: [light.hal, 'light.hal', \"light.hal\"] # light.hal\n";
const targets = [
  "light.hal",
  "switch.hal",
  "light.hall",
  "light.entry",
  "bad",
].map((id) => ({ id, search: id }));

test("rank confirmed renames, then similar IDs in the same domain and finally other domains", () => {
  const ref = targetReferences(source, "script")[0];
  const options = [
    ...targets,
    { id: "light.hal2", search: "", disabled: true },
  ];
  const ranked = (renamed?: string) =>
    repairOptions(ref, options, { renamed }).map(({ target }) => target.id);
  assert.deepEqual(ranked(), ["light.hall", "light.entry", "switch.hal"]);
  assert.deepEqual(ranked("switch.hal"), [
    "switch.hal",
    "light.hall",
    "light.entry",
  ]);
  assert.deepEqual(ranked("light.hal2"), ranked());
  assert.deepEqual(ranked("missing.home"), ranked());
});

test("repair only selected occurrences, retaining quotes, spacing, comments and order", () => {
  const refs = targetReferences(source, "script");
  const selected = [refs[2], refs[0]];
  const edits = repairEdits(source, "script", selected, "light.hall");
  assert.deepEqual(
    edits.map((e) => e.start),
    [refs[0].start, refs[2].start],
  );
  assert.equal(selected[0], refs[2]);
  let result = source;
  for (const { start, end, text } of edits.reverse())
    result = result.slice(0, start) + text + result.slice(end);
  assert.equal(
    result,
    source
      .replace("[light.hal,", "[light.hall,")
      .replace('"light.hal"', '"light.hall"'),
  );
});

test("quote bare YAML booleans and numbers without double quoting existing strings", () => {
  const text =
    "sequence:\n  - action: light.turn_on\n    target:\n      area_id: [den, 'den']\n";
  for (const value of ["true", "012", "null", "on", "büro"]) {
    const edits = repairEdits(
      text,
      "script",
      targetReferences(text, "script"),
      value,
    );
    let result = text;
    for (const edit of edits.reverse())
      result = result.slice(0, edit.start) + edit.text + result.slice(edit.end);
    assert.deepEqual(parseDraft(result, "script"), {
      sequence: [
        { action: "light.turn_on", target: { area_id: [value, value] } },
      ],
    });
  }
});

test("reject stale, mixed, duplicate, or non-target selections and unsafe IDs", () => {
  const [ref] = targetReferences(source, "script");
  const comment = source.lastIndexOf(ref.id);
  for (const refs of [
    [],
    [ref, ref],
    [{ ...ref, start: comment, end: comment + ref.id.length }],
    [{ ...ref, end: ref.end - 1 }],
    [ref, { ...ref, kind: "area" as const }],
  ]) {
    assert.throws(() => repairEdits(source, "script", refs, "light.hall"));
  }
  for (const id of [
    "bad",
    "light.hal",
    "light.hall\nkey: yes",
    "light.hall, switch.door",
    "",
  ]) {
    assert.throws(() => repairEdits(source, "script", [ref], id));
  }
  assert.throws(() => repairEdits("#" + source, "script", [ref], "light.hall"));
});

test("do not combine different target IDs or repair invalid drafts", () => {
  const text = source.replace("light.hal,", "light.hall,");
  const refs = targetReferences(text, "script");
  assert.throws(() => repairEdits(text, "script", refs, "light.entry"));
  assert.throws(() =>
    repairEdits(text + "id: stored\n", "script", [refs[0]], "light.entry"),
  );
});

test("repair dashboard references without changing literal card text", () => {
  const text =
    "views:\n  - cards:\n      - type: entity\n        entity: 'light.desk'\n        name: light.desk\n";
  const refs = targetReferences(text, "dashboard");
  const [edit] = repairEdits(text, "dashboard", refs, "light.lamp");
  assert.equal(
    text.slice(0, edit.start) + edit.text + text.slice(edit.end),
    text.replace("'light.desk'", "'light.lamp'"),
  );
});

test("repair a package without changing references in comments, secret keys or templates", () => {
  const text = `automation:
  - alias: Light 👻
    triggers:
      - trigger: state
        entity_id: light.hal # light.hal
    actions: []
script:
  lamp:
    sequence:
      - action: light.turn_on
        target:
          entity_id: 'light.hal'
      - action: light.turn_off
        target:
          entity_id: !secret light.hal
template:
  - sensor:
      - state: "{{ states('light.hal') }}"
`.replaceAll("\n", "\r\n");
  const refs = configurationTargets(sections(text, undefined));
  assert.equal(refs.length, 2);
  const changes = repairEdits(text, {}, refs, "light.hall");
  let updated = text;
  for (const { start, end, text: value } of changes.reverse())
    updated = updated.slice(0, start) + value + updated.slice(end);
  assert.equal(
    updated,
    text
      .replace("light.hal #", "light.hall #")
      .replace("entity_id: 'light.hal'", "entity_id: 'light.hall'"),
  );
  const start = text.indexOf("light.hal", text.indexOf("!secret"));
  assert.throws(
    () =>
      repairEdits(
        text,
        {},
        [{ ...refs[0], start, end: start + 9 }],
        "light.hall",
      ),
    /changed/,
  );
});

test("reject local edits if the include domain changes or another section is broken", () => {
  const text =
    "- alias: Upstairs\n  triggers:\n    - trigger: state\n      entity_id: light.hal\n";
  const refs = configurationTargets(sections(text, "automation"));
  assert.equal(refs.length, 1);
  assert.equal(
    repairEdits(text, { domain: "automation" }, refs, "light.hall").length,
    1,
  );
  assert.throws(() =>
    repairEdits(text, { domain: "script" }, refs, "light.hall"),
  );
  assert.throws(() =>
    repairEdits(
      text + "- alias: [\n",
      { domain: "automation" },
      refs,
      "light.hall",
    ),
  );
});

test("a script entity rename leaves direct action and service calls alone", () => {
  const text = `sequence:
  - action: script.old
  - service: script.old
  - action: script.turn_on
    target: {entity_id: script.old}
`;
  const refs = targetReferences(text, "script");
  const start = text.lastIndexOf("script.old");
  assert.deepEqual(repairEdits(text, "script", refs, "script.new"), [
    { start, end: start + "script.old".length, text: "script.new" },
  ]);
  const call = text.indexOf("script.old");
  assert.throws(
    () =>
      repairEdits(
        text,
        "script",
        [{ ...refs[0], start: call, end: call + "script.old".length }],
        "script.new",
      ),
    /changed/,
  );
});
