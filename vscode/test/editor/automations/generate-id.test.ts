import assert from "node:assert/strict";
import test from "node:test";

import { generateId } from "../../../src/editor/automations/generate-id.ts";

function insert(
  source: string,
  kind: "automation" | "script" | "package" = "automation",
  managed = false,
) {
  const offset = source.indexOf("⌖");
  const text = source.replace("⌖", "");
  const edit = generateId(text, offset, { kind, managed }, () => "fresh");
  if (edit)
    return text.slice(0, edit.offset) + edit.text + text.slice(edit.offset);
}

test("add an ID beside a file alias, preserving comments, list indentation and line endings", () => {
  assert.equal(
    insert(
      "automation hall:\r\n  - alias: H⌖all # keep\r\n    actions: []",
      "package",
    ),
    "automation hall:\r\n  - id: fresh\r\n    alias: Hall # keep\r\n    actions: []",
  );
  assert.equal(
    insert("alias: Hall\nid: '⌖' # keep"),
    "alias: Hall\nid: 'fresh' # keep",
  );
});

test("add IDs to managed triggers including legacy wait triggers", () => {
  assert.equal(
    insert("triggers:\n  - trigger: st⌖ate", "automation", true),
    "triggers:\n  - id: fresh\n    trigger: state",
  );
  assert.equal(
    insert(
      "sequence:\n  - wait_for_trigger:\n      - plat⌖form: sun",
      "script",
      true,
    ),
    "sequence:\n  - wait_for_trigger:\n      - id: fresh\n        platform: sun",
  );
});

test("skip existing and inherited IDs, managed identities, comments and lookalikes", () => {
  assert.equal(insert("alias: H⌖all", "automation", true), undefined);
  for (const source of [
    "alias: H⌖all\nid: existing",
    "alias: H⌖all\nid:",
    "alias: Hall # n⌖ote",
    "triggers:\n  - trigger: st⌖ate\n    id: motion",
    "trigger: st⌖ate",
    "defaults: &base {id: old}\n<<: *base\nalias: H⌖all",
    "actions:\n  - alias: H⌖all\n    action: light.turn_on",
    "actions:\n  - action: light.turn_on\n    data:\n      trigger: st⌖ate",
    "description: |\n  alias: H⌖all",
  ])
    assert.equal(insert(source), undefined, source);
});

test("retry collisions and refuse repeated IDs", () => {
  const text = "- id: taken\n- alias: Test";
  const owner = { kind: "automation", managed: false } as const;
  const values = ["fresh", "taken"];
  assert.equal(
    generateId(text, text.length, owner, () => values.pop()!)?.text,
    "id: fresh\n  ",
  );
  assert.equal(
    generateId(text, text.length, owner, () => "taken"),
    undefined,
  );
});
