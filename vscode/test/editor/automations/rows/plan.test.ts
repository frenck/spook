import assert from "node:assert/strict";
import test from "node:test";

import {
  editableRows,
  type Operation,
  rowEdit,
} from "../../../../src/editor/automations/rows/plan.ts";

// ¦ marks the cursor, or both ends of a selection. In the result it shows
// where the cursor ends up.
function apply(marked: string, operation: Operation) {
  const from = marked.indexOf("¦");
  const text = marked.replaceAll("¦", "");
  const to = Math.max(from, marked.lastIndexOf("¦") - 1);
  const rows = editableRows(text, "automation", from, to);
  const edit = rows && rowEdit(text, rows, operation);
  if (!edit) return;
  const result = text.slice(0, edit.start) + edit.text + text.slice(edit.end);
  return result.slice(0, edit.cursor) + "¦" + result.slice(edit.cursor);
}

const steps = `actions:
  # First
  - delay: 1

  - action: a.b
    data:
      text: |
        delay
  - delay: 3
`;

test("a step moves with its comment, over a whole step", () => {
  assert.equal(
    apply(steps.replace("delay: 1", "de¦lay: 1"), "down"),
    `actions:
  - action: a.b
    data:
      text: |
        delay

  # First
  ¦- delay: 1
  - delay: 3
`,
  );
});

test("moving up and down again gives back what was there", () => {
  const up = apply(steps.replace("action: a.b", "¦action: a.b"), "up")!;
  assert.match(up, /^actions:\n {2}¦- action/);
  assert.equal(apply(up, "down")?.replace("¦", ""), steps);
});

test("several steps move together, and stop at the end of the list", () => {
  const two = steps.replace("- action", "¦- action").replace("3", "3¦");
  assert.match(apply(two, "up")!, /delay: 3\n\n {2}# First\n {2}- delay: 1\n$/);
  assert.equal(apply(two, "down"), undefined);
});

test("a comment of its own stays where it is", () => {
  const text = "actions:\n  - delay: 1\n    # Loose\n  - delay: 2¦\n";
  assert.equal(apply(text, "up"), undefined);
});

test("a copy comes right below, with the cursor on it", () => {
  assert.equal(
    apply(
      "triggers:\n  - trigger: time¦\n    at: 1\nactions: []\n",
      "duplicate",
    ),
    "triggers:\n  - trigger: time\n    at: 1\n  ¦- trigger: time\n    at: 1\nactions: []\n",
  );
});

test("disabling and enabling a row gives back what was there", () => {
  const text =
    "conditions:\n  - condition: a¦\n    x: >\n      y\nactions: []\n";
  const off = apply(text, "toggle")!;
  assert.equal(
    off,
    "conditions:\n  ¦- condition: a\n    x: >\n      y\n    enabled: false\nactions: []\n",
  );
  assert.equal(apply(off, "toggle")!.replace("¦", ""), text.replace("¦", ""));
});

test("several rows get the same state", () => {
  const mixed = "actions:\n  ¦- delay: 1\n    enabled: false\n  - delay: 2¦";
  assert.equal(
    apply(mixed, "toggle"),
    "actions:\n  ¦- delay: 1\n    enabled: false\n  - delay: 2\n    enabled: false",
  );
});

test("a first or commented key keeps its line, and a template is left alone", () => {
  assert.match(
    apply("actions:\n  - enabled: false¦\n    delay: 1", "toggle")!,
    /- enabled: true\n {4}delay: 1/,
  );
  assert.match(
    apply("actions:\n  - delay: 1¦\n    enabled: false # why", "toggle")!,
    /enabled: true # why/,
  );
  assert.equal(
    apply('actions:\n  - delay: 1¦\n    enabled: "{{ x }}"', "toggle"),
    undefined,
  );
});

test("steps come out of a block with one way through", () => {
  const inside = "\n      - delay: 1\n      - delay: 2";
  const out = "actions:\n  ¦- delay: 1\n  - delay: 2";
  for (const block of [
    "- if:¦\n      - condition: a\n    then:" + inside,
    "- parallel:¦" + inside,
    "- alias: x¦\n    sequence:" + inside,
  ])
    assert.equal(apply("actions:\n  " + block, "unwrap"), out, block);
  assert.equal(
    apply(
      "actions:\n  - choose:¦\n      - conditions: []\n        sequence:\n          - delay: 1\n          - delay: 2",
      "unwrap",
    ),
    out,
  );
});

test("steps stay in a block when more than one list could run", () => {
  for (const block of [
    "- if: []¦\n    then:\n      - delay: 1\n    else:\n      - delay: 2",
    "- repeat:¦\n      count: 2\n      sequence:\n        - delay: 1",
    "- delay: 1¦",
  ])
    assert.equal(apply("actions:\n  " + block, "unwrap"), undefined, block);
});
