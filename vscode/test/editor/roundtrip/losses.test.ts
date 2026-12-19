import assert from "node:assert/strict";
import test from "node:test";
import { findLosses, newLosses } from "../../../src/editor/roundtrip/losses.ts";

test("find comments, anchors and directives, never text inside values", () => {
  const text = [
    "%YAML 1.2",
    "---",
    "# Night lights",
    "alias: 'Hall # not a comment'",
    "description: |",
    "  # Part of the description",
    "variables: &defaults",
    "  level: 10 # percent",
    "sequence: [one, # in flow",
    "  two]",
    "template: \"{{ '#' }}\"",
    "",
  ].join("\n");
  assert.deepEqual(
    findLosses(text).map(({ kind, line, text }) => [kind, line, text]),
    [
      ["directive", 0, "%YAML 1.2"],
      ["comment", 2, "# Night lights"],
      ["anchor", 6, "&defaults"],
      ["comment", 7, "# percent"],
      ["comment", 8, "# in flow"],
    ],
  );
});

test("count lines the same with CRLF and lone carriage returns", () => {
  assert.deepEqual(
    findLosses("a: 1\r\nb: 2\r\n# here\r\n").map((loss) => loss.line),
    [2],
  );
  assert.deepEqual(
    findLosses("a: 1\rb: 2\r# here\r").map((loss) => loss.line),
    [2],
  );
});

test("a routine draft without comments loses nothing", () => {
  assert.deepEqual(
    findLosses("alias: Hall\nactions:\n  - action: light.turn_on\n"),
    [],
  );
});

test("moving or re-indenting a comment is not a new loss", () => {
  const base = findLosses("# Keep\nalias: Hall\nmode: single # why\n");
  const moved = findLosses("alias: Hall\n  #   Keep\nmode:  single   #why\n");
  assert.deepEqual(newLosses(moved, base), []);
});

test("only what the base did not already lose is new, counted per copy", () => {
  const base = findLosses("# same\na: 1\n");
  const submitted = findLosses("# same\na: 1\n# same\n# other\n");
  assert.deepEqual(
    newLosses(submitted, base).map((loss) => [loss.line, loss.text]),
    [
      [2, "# same"],
      [3, "# other"],
    ],
  );
  assert.equal(newLosses(submitted).length, 3);
});
