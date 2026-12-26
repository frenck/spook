import assert from "node:assert/strict";
import test from "node:test";

import { outline } from "../../../src/editor/navigation/outline.ts";
import type { OutlineItem } from "../../../src/editor/navigation/outline-item.ts";

function checkRanges(items: OutlineItem[], start: number, end: number) {
  for (const item of items) {
    assert.ok(start <= item.start && item.end <= end, item.name);
    assert.ok(
      item.start <= item.selectionStart && item.selectionEnd <= item.end,
    );
    assert.ok(item.selectionStart < item.selectionEnd);
    checkRanges(item.children, item.start, item.end);
    start = item.end;
  }
}

test("jump to a script alias in the draft with CRLF and emoji", () => {
  const text = [
    "alias: 🌙",
    "sequence:",
    "  - action: light.turn_off",
    "    alias: Kitchen 🌙",
    "  - delay: 2",
    "mode: single",
  ].join("\r\n");
  const groups = outline(text, "script");
  checkRanges(groups, 0, text.length);
  const step = groups[0].children[0];
  assert.equal(
    text.slice(step.selectionStart, step.selectionEnd),
    "Kitchen 🌙",
  );
  assert.equal(
    text.slice(groups[0].start, groups[0].end).split("\r\n").at(-1),
    "  - delay: 2",
  );
});

test("keep earlier views visible while typing a new one", () => {
  const text = "views:\n  - title: Kitchen\n    cards: []\n  - title: [";
  const views = outline(text, "dashboard");
  assert.equal(views[0].name, "Kitchen");
  checkRanges(views, 0, text.length);
  assert.deepEqual(outline(text, "automation"), []);
});

test("ignore non-mapping drafts and do not follow recursive aliases", () => {
  for (const text of ["", "[]", "hello", "# comment"])
    assert.deepEqual(outline(text, "dashboard"), []);
  const groups = outline("actions: &steps [{parallel: *steps}]", "automation");
  assert.deepEqual(groups[0].children[0].children, []);
});

test("script inputs select field IDs and metadata keys without showing their values", () => {
  const text = `alias: 🌙
fields:
  "room":
    name: Room
    description: private_description
    selector: {text: {}}
    example: private_example
    required: true
    default: {sequence: [{action: hidden.example}]}
  brightness: {name: Brightness, required: false}
sequence: []`.replaceAll("\n", "\r\n");
  const groups = outline(text, "script");
  checkRanges(groups, 0, text.length);
  const selected = (item: OutlineItem) =>
    text.slice(item.selectionStart, item.selectionEnd);
  assert.deepEqual(groups.map(selected), ["fields", "sequence"]);
  const fields = groups[0].children;
  assert.deepEqual(fields.map(selected), ['"room"', "brightness"]);
  assert.deepEqual(fields[0].children.map(selected), [
    "name",
    "description",
    "selector",
    "example",
    "required",
    "default",
  ]);
  assert.equal(
    fields[1].children[1].selectionStart,
    text.lastIndexOf("required"),
  );
  assert.doesNotMatch(JSON.stringify(groups), /private_|hidden\.example/);
  assert.deepEqual(outline(text, "automation").map(selected), ["sequence"]);
});
