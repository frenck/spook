import assert from "node:assert/strict";
import test from "node:test";

import { applyEdits } from "../../../src/editor/yaml/spans.ts";

test("edits land where they belong, whatever order they come in", () => {
  const edits = [
    { start: 4, end: 9, text: "" },
    { start: 14, end: 17, text: "4" },
    // New text right where something else goes.
    { start: 4, end: 4, text: "new: 1\n" },
  ];
  for (const given of [edits, [...edits].reverse()])
    assert.equal(
      applyEdits("one\ntwo\n\nthree: 3\n", given),
      "one\nnew: 1\nthree4\n",
    );
  assert.equal(applyEdits("one", []), "one");
});
