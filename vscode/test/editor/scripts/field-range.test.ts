import assert from "node:assert/strict";
import test from "node:test";

import { scriptFieldRange } from "../../../src/editor/scripts/field-range.ts";

test("scriptFieldRange finds the exact key inside root fields", () => {
  const text =
    "sequence: []\nfields:\n  room:\n    description: Where\n  mood: {}\n";
  assert.deepEqual(scriptFieldRange(text, "mood"), {
    start: text.indexOf("mood"),
    end: text.indexOf("mood") + 4,
  });
  assert.deepEqual(scriptFieldRange(text, "room"), {
    start: text.indexOf("room"),
    end: text.indexOf("room") + 4,
  });
  assert.equal(scriptFieldRange(text, "moo"), undefined);
  assert.equal(scriptFieldRange(text, "missing"), undefined);
});

test("scriptFieldRange excludes key quotes and keeps decoded matching", () => {
  const double = 'sequence: []\nfields:\n  "my field": {}\n';
  assert.deepEqual(scriptFieldRange(double, "my field"), {
    start: double.indexOf('"my field"') + 1,
    end: double.indexOf('"my field"') + 9,
  });

  const single = "sequence: []\nfields:\n  'my field': {}\n";
  assert.deepEqual(scriptFieldRange(single, "my field"), {
    start: single.indexOf("'my field'") + 1,
    end: single.indexOf("'my field'") + 9,
  });

  const escaped = 'sequence: []\nfields:\n  "na\\u006de": {}\n';
  const range = scriptFieldRange(escaped, "name");
  assert.ok(range);
  assert.equal(escaped.slice(range.start, range.end), "na\\u006de");
});

test("scriptFieldRange preserves UTF-16 offsets", () => {
  const text = '# 😀\nsequence: []\nalias: 😀\nfields:\n  "na😀me": {}\n';
  const start = text.indexOf('"na😀me"') + 1;
  assert.deepEqual(scriptFieldRange(text, "na😀me"), {
    start,
    end: start + "na😀me".length,
  });
});

test("scriptFieldRange requires a single script with a sequence", () => {
  assert.equal(scriptFieldRange("fields:\n  room: {}\n", "room"), undefined);
  assert.equal(
    scriptFieldRange("sequence: {}\nfields:\n  room: {}\n", "room"),
    undefined,
  );
  assert.equal(
    scriptFieldRange("sequence: []\nfields: {}\n", "room"),
    undefined,
  );
  assert.equal(
    scriptFieldRange("sequence: []\nfields:\n  - room\n", "room"),
    undefined,
  );
  assert.equal(
    scriptFieldRange(
      "script:\n  hall:\n    sequence: []\n    fields:\n      room: {}\n",
      "room",
    ),
    undefined,
  );
});

test("scriptFieldRange rejects duplicates and malformed YAML", () => {
  assert.equal(
    scriptFieldRange("sequence: []\nfields:\n  room: {}\n  room: {}\n", "room"),
    undefined,
  );
  assert.equal(
    scriptFieldRange(
      'sequence: []\nfields:\n  room: {}\n  "room": {}\n',
      "room",
    ),
    undefined,
  );
  assert.equal(
    scriptFieldRange(
      "sequence: []\nsequence: []\nfields:\n  room: {}\n",
      "room",
    ),
    undefined,
  );
  assert.equal(
    scriptFieldRange("sequence: []\nfields:\n  room: [\n", "room"),
    undefined,
  );
  assert.equal(
    scriptFieldRange(
      "sequence: []\nfields:\n  room: {}\n---\nsequence: []\n",
      "room",
    ),
    undefined,
  );
});

test("scriptFieldRange rejects tags, anchors, aliases and merge keys", () => {
  assert.equal(
    scriptFieldRange("sequence: []\nfields: !map\n  room: {}\n", "room"),
    undefined,
  );
  assert.equal(
    scriptFieldRange("sequence: []\nfields:\n  room: !secret x\n", "room"),
    undefined,
  );
  assert.equal(
    scriptFieldRange("sequence: []\nfields: &fields\n  room: {}\n", "room"),
    undefined,
  );
  assert.equal(
    scriptFieldRange("sequence: []\nfields:\n  &key room: {}\n", "room"),
    undefined,
  );
  assert.equal(
    scriptFieldRange(
      "sequence: []\nfields:\n  room: &value {}\n  other: *value\n",
      "room",
    ),
    undefined,
  );
  assert.equal(
    scriptFieldRange(
      "base: &base\n  room: {}\nsequence: []\nfields:\n  <<: *base\n",
      "room",
    ),
    undefined,
  );
  assert.equal(
    scriptFieldRange(
      "base: {room: {}}\nsequence: []\nfields:\n  <<: {room: {}}\n",
      "room",
    ),
    undefined,
  );
});

test("scriptFieldRange rejects ambiguous key declarations", () => {
  assert.equal(
    scriptFieldRange("sequence: []\nfields:\n  ? [a, b]\n  : {}\n", "room"),
    undefined,
  );
  assert.equal(
    scriptFieldRange("sequence: []\nfields:\n  |\n    room\n  : {}\n", "room"),
    undefined,
  );
  assert.equal(
    scriptFieldRange(
      "sequence: []\nfields:\n  room: {}\n  !tag other: {}\n",
      "room",
    ),
    undefined,
  );
});

test("a single action mapping is valid but a script dictionary is ambiguous", () => {
  const text = "fields: {room: {}}\nsequence: {action: light.turn_on}\n";
  assert.deepEqual(scriptFieldRange(text, "room"), { start: 9, end: 13 });
  for (const value of ["sequence: []", "use_blueprint: {path: a.yaml}"])
    assert.equal(
      scriptFieldRange(text.replace("action: light.turn_on", value), "room"),
      undefined,
    );
});
