import assert from "node:assert/strict";
import test from "node:test";

import { parse } from "yaml";

import { targetSlot } from "../../../src/editor/target-insertion/target-slot.ts";

function slot(text: string) {
  return targetSlot(
    { kind: "script", text, start: 10, current: () => true },
    10 + text.length,
  );
}

test("keep the branch dash when inserting the first action of a parallel list", () => {
  const branch = "sequence:\r\n  - parallel:\r\n      - ";
  for (const row of ["-", "- ", "- action: ", "- service:"]) {
    const text = branch + row;
    const position = slot(text);
    assert.deepEqual(position, {
      start: 10 + branch.length,
      end: 10 + text.length,
      kind: "action",
      prefix: "",
      indent: " ".repeat(8),
    });
  }
});

test("indent an empty condition list in a compact parallel branch", () => {
  const text = "sequence:\n  - parallel:\n      - - if: []";
  const position = slot(text);
  assert.equal(position?.kind, "condition");
  assert.ok(position);
  const expanded =
    text.slice(0, position.start - 10) +
    position.prefix +
    "- condition: light.is_on\n" +
    position.indent +
    "  target: {}";
  assert.deepEqual(parse(expanded), {
    sequence: [
      { parallel: [[{ if: [{ condition: "light.is_on", target: {} }] }]] },
    ],
  });
});

test("reject bare action lists outside parallel branches and mismatched keys", () => {
  for (const text of [
    "sequence:\n  - - action: ",
    "sequence:\n  - if: []\n    then:\n      - - action: ",
    "sequence:\n  - parallel:\n      - - trigger: ",
    "sequence:\n  - parallel:\n      - - - action: ",
    "sequence:\n  - action: script.run\n    data:\n      parallel:\n        - - action: ",
  ])
    assert.equal(slot(text), undefined, text);
});
