import assert from "node:assert/strict";
import test from "node:test";

import { sections } from "../../../src/editor/configuration/sections.ts";
import { scriptInputEdit } from "../../../src/editor/scripts/input-edit.ts";

function plan(text: string, missing = ["room"], pos = text.indexOf("script.")) {
  return scriptInputEdit(
    { text, start: 0, end: text.length, kind: "script" },
    pos,
    missing,
  );
}

test("insert direct inputs at the exact linked action with comments and CRLF", () => {
  const text = `automation:
  - alias: 🌙
    actions:
      - action: script.wake
      - action: 'script.wake' # here
      - delay: 1
  - alias: Next
    actions: []`.replaceAll("\n", "\r\n");
  const [section] = sections(text, undefined);
  const edit = scriptInputEdit(section, text.lastIndexOf("wake"), [
    "room",
    "level",
  ]);
  assert.ok(edit);
  assert.equal(edit.start, edit.end);
  assert.equal(
    text.slice(0, edit.start) + edit.text + text.slice(edit.end),
    text.replace(
      "# here",
      "# here\r\n        data:\r\n          room:\r\n          level:",
    ),
  );
});

test("append fields at the existing indentation without swallowing siblings", () => {
  const text = `sequence:
    - service: script.wake
      data:
          duration: 4 # seconds
      alias: Example`;
  const edit = plan(text, ["on"]);
  assert.ok(edit);
  assert.equal(edit.text, "\n          'on':");
  assert.equal(edit.start, text.indexOf("\n      alias"));
});

test("launch inputs belong to data.variables, even with a legacy data target", () => {
  for (const [body, expected] of [
    [
      "target: {entity_id: script.wake}",
      "    data:\n      variables:\n        room:",
    ],
    [
      "data:\n        entity_id: script.wake",
      "        variables:\n            room:",
    ],
    [
      "data:\n      entity_id: script.wake\n      variables:\n        level: 2",
      "        room:",
    ],
  ]) {
    const text = "sequence:\n  - action: script.turn_on\n    " + body;
    assert.deepEqual(plan(text), {
      start: text.length,
      end: text.length,
      text: "\n" + expected,
    });
  }
});

test("refuse uncertain owners, flow edits, unsafe keys and existing inputs", () => {
  for (const row of [
    "{action: script.wake}",
    "action: script.turn_on",
    "action: script.turn_on\n    target: {entity_id: [script.a,script.b]}",
    "action: script.turn_on\n    entity_id: script.wake\n    data:\n      variables: {mode: slow}",
    "action: script.turn_on\n    entity_id: script.wake\n    data:\n      variables:\n        room: 1",
    "action: script.reload",
    "action: script.wake\n    data: {mode: slow}",
    "action: script.wake\n    data:\n      room: 2",
    "action: script.wake\n    data: &args\n      duration: 1",
    "action: script.wake\n    data:\n      duration: !secret seconds",
    "action: script.wake\n    data_template: {}",
    "action: script.wake\n    service: script.other",
    "action: script.wake\n    data:\n      <<: {}",
    "variables: {action: script.wake}",
  ])
    assert.equal(plan("sequence:\n  - " + row), undefined, row);
  const text = "sequence:\n  - action: script.wake";
  for (const missing of [[], ["room", "room"], ["room:\nkey"], ["entity_id"]])
    assert.equal(plan(text, missing), undefined);
  assert.equal(plan(text, ["room"], text.indexOf("action")), undefined);
});

test("fill a blank data or variables header while preserving its comment", () => {
  const direct =
    "sequence:\n  - action: script.wake\n    data: # here\n    alias: Wake";
  const launch =
    "sequence:\n  - action: script.turn_on\n    entity_id: script.wake\n    data:\n      variables: # here";
  for (const [text, value] of [
    [direct, "\n      room:"],
    [launch, "\n        room:"],
  ]) {
    const start = text.indexOf("# here") + 6;
    assert.deepEqual(plan(text), { start, end: start, text: value });
  }
});

test("preserve input case and quote YAML keywords in both call styles", () => {
  for (const [call, indent] of [
    ["script.wake", "      "],
    ["script.turn_on\n    target: {entity_id: script.wake}", "        "],
  ]) {
    const text = "sequence:\n  - action: " + call;
    const edit = plan(text, ["roomName", "ON", "Yes", "Null", "FALSE"]);
    assert.ok(edit);
    assert.ok(
      edit.text.endsWith(
        ["roomName:", "'ON':", "'Yes':", "'Null':", "'FALSE':"]
          .map((key) => "\n" + indent + key)
          .join(""),
      ),
    );
  }
});

test("expand empty input maps without losing comments or sibling actions", () => {
  for (const [action, header, added] of [
    ["script.wake", "data: {}", "      room:"],
    [
      "script.turn_on\n    target: {entity_id: script.wake}",
      "data: { }",
      "      variables:\n        room:",
    ],
    [
      "script.turn_on\n    entity_id: script.wake",
      "data:",
      "      variables:\n        room:",
    ],
    [
      "script.turn_on\n    entity_id: script.wake",
      "data:\n      variables: {}",
      "        room:",
    ],
  ]) {
    const text = `sequence:
  - action: ${action}
    ${header} # keep
  - delay: 1`.replaceAll("\n", "\r\n");
    const edit = plan(text);
    assert.ok(edit, header);
    assert.equal(
      text.slice(0, edit.start) + edit.text + text.slice(edit.end),
      text
        .replace(/ \{ *\}/, "")
        .replace("# keep", "# keep\r\n" + added.replaceAll("\n", "\r\n")),
    );
  }
});

test("do not expand multiline maps with comments or explicit null inputs", () => {
  for (const value of ["{\n      # keep\n    }", "null", "~", "!input args"]) {
    assert.equal(
      plan(
        "sequence:\n  - action: script.turn_on\n    entity_id: script.wake\n    data: " +
          value,
      ),
      undefined,
    );
  }
});
