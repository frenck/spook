import assert from "node:assert/strict";
import test from "node:test";

import {
  entityAt,
  referenceMatches,
  textMatches,
} from "../../../src/editor/search/search-matches.ts";

test("literal queries keep UTF-16 columns, CRLF lines and regex punctuation", () => {
  const text = "abc\r\n💡 [A.*] [a.*]\r\n# [A.*]";
  assert.deepEqual(textMatches(text, "[a.*]", 2), [
    { line: 1, start: 3, end: 8, preview: "💡 [A.*] [a.*]" },
    { line: 1, start: 9, end: 14, preview: "💡 [A.*] [a.*]" },
  ]);
  assert.equal(textMatches(text, "[a.*]", 3).length, 3);
  for (const query of ["", "abc\r", "\n"])
    assert.deepEqual(textMatches(text, query, 3), []);
  assert.deepEqual(textMatches(text, "abc", 0), []);
});

test("references follow quoted and folded template scalars and skip YAML comments", () => {
  const text = [
    "# light.desk",
    "entity_id: light.desk # light.desk",
    "value: >- # light.desk",
    "  {{ states.light.desk.state }}",
    "  {{ states('light.desk') }}",
    "entities: [light.desk, 'light.desk']",
    'name: "💡 # light.desk"',
  ].join("\r\n");
  const hits = referenceMatches(text, "light.desk", 20);
  assert.deepEqual(
    hits.map((hit) => hit.line),
    [1, 3, 4, 5, 5, 6],
  );
  for (const hit of hits) {
    const lines = text.split("\r\n");
    assert.equal(lines[hit.line].slice(hit.start, hit.end), "light.desk");
    const offset = lines.slice(0, hit.line).join("\r\n").length + 2 + hit.start;
    assert.equal(entityAt(text, offset + 4), "light.desk");
  }
  assert.equal(entityAt(text, 3), undefined);
  assert.equal(referenceMatches(text, "light.desk", 2).length, 2);
  assert.equal(referenceMatches(text, "light.desk", 0).length, 0);
});

test("do not match another ID, a property chain or a service name as an entity", () => {
  const text =
    "entities: [light.desk_2, other.light.desk, light.desk.extra, light.desk-alt, Light.desk, alight.desk, light.deskA]\naction: light.turn_on\n";
  assert.deepEqual(referenceMatches(text, "light.desk", 10), []);
  assert.equal(entityAt(text, text.indexOf("turn_on")), undefined);
});

test("script calls include action and service forms and dashboard tap actions", () => {
  const text =
    "actions:\n  - action: script.welcome\n  - service: script.welcome\ntap_action:\n  perform_action: script.welcome";
  assert.equal(referenceMatches(text, "script.welcome", 10).length, 3);
  assert.equal(entityAt(text, text.length), "script.welcome");
});
