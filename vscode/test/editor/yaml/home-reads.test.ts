import assert from "node:assert/strict";
import test from "node:test";

import { homeReads, needsQuotes } from "../../../src/editor/yaml/home-reads.ts";

// What PyYAML makes of these words, the reader that Home Assistant uses.
const words: [string, unknown][] = [
  ["on", true],
  ["On", true],
  ["OFF", false],
  ["yes", true],
  ["No", false],
  ["TRUE", true],
  ["false", false],
  ["oN", "text"],
  ["y", "text"],
  ["n", "text"],
  ["", null],
  ["~", null],
  ["Null", null],
  ["5", 5],
  ["-0.5", -0.5],
  ["1_000", 1000],
  ["010", 8],
  ["08", "text"],
  ["0x1F", 31],
  ["1.5e+3", 1500],
  ["1e5", "text"],
  ["-.inf", -Infinity],
  ["07:30", "text"],
  ["7:30", 450],
  ["17:30", 1050],
  ["17:30:00", 63000],
  ["17:60", "text"],
  ["0:30.5", 30.5],
  ["2026-01-01", "date"],
  ["2026-1-1", "text"],
  ["2026-1-1 1:02:03", "date"],
  ["2026-01-01T01:02:03.5+01:00", "date"],
  ["living_room", "text"],
];

test("a plain word is read the way Home Assistant reads a file", () => {
  for (const [word, expected] of words) {
    const read = homeReads(word);
    const value =
      read.type === "nothing" ? null : "value" in read ? read.value : read.type;
    assert.equal(value, expected, word);
  }
});

test("only what is read as something else needs quotes", () => {
  for (const word of ["on", "17:30", "2026-01-01", "<<", "=", "y"])
    assert.equal(needsQuotes(word), true, word);
  for (const word of ["home", "07:30", "one two", "1.2.3"])
    assert.equal(needsQuotes(word), false, word);
  // The place of something on a floor plan has these.
  assert.equal(needsQuotes("y", true), false);
  assert.equal(needsQuotes("on", true), true);
});
