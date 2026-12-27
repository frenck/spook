import assert from "node:assert/strict";
import test from "node:test";

import {
  moveEdit,
  moveOffset,
} from "../../../../src/editor/dashboards/live-preview/typed.ts";
import { applyEdits } from "../../../../src/editor/yaml/spans.ts";
import { difference } from "../../../../src/editor/yaml/spans.ts";

test("an edit moves along with typing, and stops at typing against it", () => {
  const edit = { start: 10, end: 14, text: "new" };
  const before = { start: 2, end: 4, text: "longer" };
  const behind = { start: 20, end: 21, text: "" };
  assert.deepEqual(moveEdit(edit, [before, behind]), {
    start: 14,
    end: 18,
    text: "new",
  });
  for (const against of [
    { start: 8, end: 10, text: "" },
    { start: 12, end: 12, text: "x" },
    { start: 14, end: 14, text: "x" },
    { start: 0, end: 30, text: "all" },
  ])
    assert.equal(moveEdit(edit, [against]), undefined);
});

test("a place in deleted text goes to where that was", () => {
  assert.equal(moveOffset(10, [{ start: 5, end: 20, text: "abc" }]), 5);
  assert.equal(moveOffset(10, [{ start: 5, end: 10, text: "abc" }]), 8);
  assert.equal(moveOffset(10, [{ start: 11, end: 12, text: "" }]), 10);
});

test("the difference of two texts turns one into the other", () => {
  for (const [before, after] of [
    ["", "a"],
    ["aaa", "aa"],
    ["same", "same"],
    ["one two", "one more two"],
  ])
    assert.equal(applyEdits(before, [difference(before, after)]), after);
});
