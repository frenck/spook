import assert from "node:assert/strict";
import test from "node:test";

import { parse } from "yaml";

import { scriptCallFix } from "../../../src/editor/scripts/call-style.ts";

const scripts = {
  action: (entity: string) =>
    entity === "script.renamed" ? "script.original" : undefined,
  entity: (action: string) =>
    action === "script.original" ? "script.renamed" : undefined,
};

function apply(text: string) {
  const fix = scriptCallFix(text, text.indexOf("script."), scripts);
  assert.ok(fix);
  assert.equal(fix.id, "script.original");
  for (const { start, end, text: value } of fix.changes.sort(
    (a, b) => b.start - a.start,
  ))
    text = text.slice(0, start) + value + text.slice(end);
  return text;
}

test("change waiting behavior without losing a renamed entity, comments or nested values", () => {
  const text = `actions:
  - if: []
    then:
      - alias: Test
        action: 'script.original' # wait
        data: # parameters
          text: "{{ greeting }}" # keep
          nested:
            - value: |
                hello
                world
      - delay: 5
`.replaceAll("\n", "\r\n");
  const started = apply(text);
  assert.match(started, /action: 'script.turn_on' # wait\r\n/);
  const step = parse(started).actions[0].then[0];
  assert.deepEqual(step.target, { entity_id: "script.renamed" });
  assert.deepEqual(step.data.variables, parse(text).actions[0].then[0].data);
  assert.equal(apply(started), text);
});

test("lift variables while keeping comments on removed keys", () => {
  const text = `sequence:
  - service: script.turn_on
    target: # who
      entity_id: "script.renamed" # receiver
    data:
      variables: # options
        value: 'yes'
`;
  const result = apply(text);
  assert.match(result, /service: "script.original"/);
  for (const note of ["# who", "# receiver", "# options", "'yes'"])
    assert.ok(result.includes(note));
  assert.deepEqual(parse(result).sequence, [
    { service: "script.original", data: { value: "yes" } },
  ]);
});

test("no arguments and inline arguments round trip", () => {
  for (const suffix of ["", "\n    data: {message: 'hello'} # keep"]) {
    const text = "sequence:\n  - action: script.original" + suffix;
    assert.equal(apply(apply(text)).trimEnd(), text);
  }
});

test("decline ambiguous calls, target-like inputs and response handling", () => {
  for (const row of [
    "script.other",
    "script.original\n    response_variable: reply",
    "script.original\n    data: {area_id: room}",
    "script.original\n    service: script.original",
    "script.original\n    data: !input values",
    "script.original\n    data: &args {x: 2}",
    "script.original\n    target: {}",
    "script.turn_on\n    target: {entity_id: script.unknown}",
    "script.turn_on\n    target: {entity_id: [script.renamed, script.other]}",
    "script.turn_on\n    target: {entity_id: script.renamed, area_id: room}",
    "script.turn_on\n    target: {entity_id: script.renamed}\n    data: {extra: 3}",
    "script.turn_on\n    target: {entity_id: '{{ current }}'}",
  ]) {
    const text = "actions:\n  - action: " + row;
    assert.equal(
      scriptCallFix(text, text.indexOf("script."), scripts),
      undefined,
      row,
    );
  }
});

test("accept a single literal target in a block list", () => {
  const text = `sequence:
  - action: script.turn_on
    target:
      entity_id:
        - script.renamed # one
    data:
      variables: {level: 1}
`;
  const result = apply(text);
  assert.match(result, /# one/);
  assert.deepEqual(parse(result).sequence, [
    { action: "script.original", data: { level: 1 } },
  ]);
});

test("an empty last input never pulls the rest of the step in", () => {
  const direct = `sequence:
  - action: script.original
    data:
      title: # optional
    enabled: false # paused
    continue_on_error: true
`;
  const started = apply(direct);
  assert.deepEqual(parse(started).sequence, [
    {
      action: "script.turn_on",
      target: { entity_id: "script.renamed" },
      data: { variables: { title: null } },
      enabled: false,
      continue_on_error: true,
    },
  ]);
  assert.deepEqual(parse(apply(started)), parse(direct));

  // The arguments may also come before the target that is removed.
  const launch = `sequence:
  - action: script.turn_on
    data:
      variables:
        title: # optional
    target:
      entity_id: script.renamed
    enabled: false
`;
  assert.deepEqual(parse(apply(launch)).sequence, [
    { action: "script.original", data: { title: null }, enabled: false },
  ]);
});

test("a note stays with the step", () => {
  const text = "sequence:\n  - action: script.original\n    note: Say hello\n";
  assert.equal(parse(apply(text)).sequence[0].note, "Say hello");
});
