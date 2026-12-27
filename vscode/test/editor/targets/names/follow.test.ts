import assert from "node:assert/strict";
import test from "node:test";

import { followed } from "../../../../src/editor/targets/names/follow.ts";
import type { TargetReference } from "../../../../src/editor/targets/target-references.ts";

const text = "area_id: [hall, attic]\ndevice_id: lamp\n";
const references = [...text.matchAll(/hall|attic|lamp/g)].map(
  ({ 0: id, index }): TargetReference => ({
    kind: "area",
    id,
    start: index,
    end: index + id.length,
  }),
);

// Edits as an editor gives them: all against the text from before.
function after(...edits: [find: string, put: string, at?: number][]) {
  const changes = edits.map(([find, put, at = 0]) => ({
    rangeOffset: text.indexOf(find) + at,
    rangeLength: at ? 0 : find.length,
    text: put,
  }));
  let next = text;
  for (const change of [...changes].sort(
    (a, b) => b.rangeOffset - a.rangeOffset,
  ))
    next =
      next.slice(0, change.rangeOffset) +
      change.text +
      next.slice(change.rangeOffset + change.rangeLength);
  return followed(references, changes, next).map(({ id, start, end }) => {
    assert.equal(next.slice(start, end), id);
    return id;
  });
}

test("targets move along with what is typed around them", () => {
  assert.deepEqual(after(["area_id", "# a line\r\narea_id"]), [
    "hall",
    "attic",
    "lamp",
  ]);
  assert.deepEqual(after(["[", "[ "], ["\ndevice", "\n\n  device"]), [
    "hall",
    "attic",
    "lamp",
  ]);
});

test("an ID that changed is another one", () => {
  assert.deepEqual(after(["attic", "x", 5]), ["hall", "lamp"]);
  assert.deepEqual(after(["attic", "x", 2]), ["hall", "lamp"]);
  assert.deepEqual(after([" attic", " my_attic"]), ["hall", "lamp"]);
  assert.deepEqual(after(["hall, ", ""]), ["attic", "lamp"]);
});
