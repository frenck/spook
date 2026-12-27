import assert from "node:assert/strict";
import test from "node:test";

import { parse, parseDocument } from "yaml";

import {
  documentText,
  missingQuotes,
  quotesLike,
  yamlText,
} from "../../../src/editor/yaml/write.ts";

test("text that a file reads as something else gets quotes", () => {
  const value = {
    to: "on",
    from: ["off", "home", "2026-01-01"],
    at: "17:30",
    early: "07:30",
    enabled: true,
    level: 5,
    on: { x: 1, y: 2 },
  };
  const text = yamlText(value, { lineWidth: 0 });
  assert.equal(
    text,
    `to: "on"
from:
  - "off"
  - home
  - "2026-01-01"
at: "17:30"
early: 07:30
enabled: true
level: 5
"on":
  x: 1
  y: 2
`,
  );
  assert.deepEqual(parse(text), value);
});

test("what somebody wrote keeps the way it was written", () => {
  const document = parseDocument("to: on\nfrom: 'off'\nstate: idle\n");
  document.set("state", "off");
  document.set("last", "yes");
  assert.equal(
    documentText(document, { lineWidth: 0 }),
    'to: on\nfrom: \'off\'\nstate: "off"\nlast: "yes"\n',
  );
});

test("two texts that only differ in quotes are the same next to each other", () => {
  const old = "triggers:\n  - to: on\n    from: 'off'\n  - to: [on, idle]\n";
  const now =
    'triggers:\n  - to: "on"\n    from: "off"\n  - to: ["on", idle]\n';
  assert.equal(quotesLike(now, old), old);
  assert.equal(quotesLike(old, now), now);
});

test("a real difference stays one, also when a list got longer", () => {
  const old = "- to: on\n- to: off\n";
  assert.equal(
    quotesLike('- to: home\n- to: "on"\n- to: "off"\n- state: "on"\n', old),
    '- to: home\n- to: on\n- to: off\n- state: "on"\n',
  );
  // A boolean is not the text.
  assert.equal(quotesLike('- to: "true"\n', "- to: true\n"), '- to: "true"\n');
});

test("text with a mistake in it changes nothing", () => {
  const now = 'to: "on"\r\nfrom: "off"\r\n';
  assert.equal(quotesLike(now, "to: on\n  from: off\n"), now);
  assert.equal(quotesLike(now, "to: on\n"), 'to: on\r\nfrom: "off"\r\n');
});

test("missing quotes are only found between the places that were asked for", () => {
  const text = 'to: on\nfrom: off\nstate: "on"\nenabled: true\n';
  const start = text.indexOf("from");
  assert.deepEqual(missingQuotes(text, start, text.length), [
    { start: 13, end: 16, text: '"off"' },
  ]);
});
