import assert from "node:assert/strict";
import test from "node:test";
import { parseDraft } from "../../../src/editor/drafts/draft.ts";
import { targetReferences } from "../../../src/editor/targets/target-references.ts";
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
    repairOptions(ref, options, renamed).map((t) => t.id);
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
