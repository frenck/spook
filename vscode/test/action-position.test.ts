import assert from "node:assert/strict";
import test from "node:test";
import { actionPosition } from "../src/automations/action-position.ts";

function complete(draft: string) {
  const text = draft.replace("|", "");
  const span = actionPosition(text, draft.indexOf("|"));
  if (span)
    return text.slice(0, span.start) + "spook.boo" + text.slice(span.end);
}

test("replace the full action ID and keep quotes, comments and line endings", () => {
  for (const value of ["|", "'|'", '"spook.|boo"', "sp|ook.boo", "spook.|"]) {
    const draft = `actions:\r\n  - action: ${value} # step\r\n`;
    assert.equal(
      complete(draft),
      draft.replace(/[a-z_.]*\|[a-z_.]*/, "spook.boo"),
    );
  }
});

test("legacy and nested action sequences", () => {
  for (const section of [
    "action:\n  service: |",
    "actions:\n  - choose:\n      - sequence:\n          - action: |",
    "actions:\n  - repeat:\n      sequence:\n        - service: |",
    "actions:\n  - parallel:\n      - sequence:\n          - action: |",
    "actions:\n  - then:\n      - action: |",
  ])
    assert.equal(complete(section), section.replace("|", "spook.boo"));
});

test("skip lookalike keys outside action steps", () => {
  for (const section of [
    "triggers:\n  - action: |",
    "actions:\n  - data:\n      action: |",
    "actions:\n  - variables:\n      service: |",
    "actions:\n  - action: light.on # |",
    "actions:\n  - action: '{{ | }}'",
    "actions:\n  - data:\n      message: >\n        action: |",
    "actions:\n  - action: light.on\n    target:\n      entity_id: |",
  ])
    assert.equal(complete(section), undefined);
});
