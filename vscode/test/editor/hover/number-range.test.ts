import assert from "node:assert/strict";
import test from "node:test";

import { numberRange } from "../../../src/editor/hover/number-range.ts";

test("hover includes the full sign, integer and fractional parts of a plain YAML number", () => {
  for (const literal of [
    "0",
    "-23",
    "+42",
    "-0.25",
    "+3.5",
    ".75",
    "-.5",
    "1.",
  ]) {
    const prefix = "alias: 🌡\ufe0f\r\ndata:\r\n  temperature: ";
    const text = prefix + literal + "  # indoor\r\n";
    const start = prefix.length;
    const end = start + literal.length;
    for (let offset = start; offset <= end; offset++)
      assert.deepEqual(numberRange(text, offset), { start, end }, literal);
    assert.equal(numberRange(text, start - 1), undefined);
    assert.equal(numberRange(text, end + 1), undefined);
  }
});

test("numeric list entries and flow values keep distinct ranges", () => {
  const text = "values:\n  - -42\n  - {rgb: [0, +128, 255]}";
  for (const literal of ["-42", "0", "+128", "255"]) {
    const start = text.indexOf(literal);
    assert.deepEqual(numberRange(text, start), {
      start,
      end: start + literal.length,
    });
  }
});

test("no numeric fragments inside other scalars, keys, comments or templates", () => {
  for (const text of [
    "value: sensor.123",
    "value: light.room_12",
    "value: 2026-01-19T13:02:01",
    "value: 12:34:56",
    "value: 10.1.2.3",
    "value: 123 watts",
    "value: 1.2.3",
    "value: 1e5",
    "value: 0x12",
    "value: '12'",
    'value: "-12.3"',
    "value: !secret 123",
    "value: text # 123",
    "123: other",
    "value: '{{ 1 + 2 }}'",
    "value: |\n  123",
    "value: >\n  {% if x %}\n    123\n  {% endif %}",
    "value: [[[ 123 ]]]",
  ]) {
    for (const match of text.matchAll(/\d/g))
      assert.equal(numberRange(text, match.index), undefined, text);
  }
});
