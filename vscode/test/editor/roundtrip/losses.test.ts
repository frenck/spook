import assert from "node:assert/strict";
import test from "node:test";

import {
  findLosses,
  managedLossWarnings,
  newLosses,
} from "../../../src/editor/roundtrip/losses.ts";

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

test("warn on every managed loss at its exact UTF-16 range, including duplicate comments", () => {
  const text = [
    "\ufeff%YAML 1.2 # header",
    "---",
    "# private",
    "alias: Kitchen 👻 # private",
    "variables: &defaults",
    "  level: 10 # 💡 brightness   ",
    "other: *defaults",
    "sequence: [one, # flow",
    "  two]",
    "description: |- # block",
    "  # inside",
    "#",
  ].join("\r\n");
  const warnings = managedLossWarnings(text);
  assert.deepEqual(
    warnings.map(({ code, start, end }) => [code, text.slice(start, end)]),
    [
      ["roundtrip.directive", "%YAML 1.2"],
      ["roundtrip.comment", "# header"],
      ["roundtrip.comment", "# private"],
      ["roundtrip.comment", "# private"],
      ["roundtrip.anchor", "&defaults"],
      ["roundtrip.comment", "# 💡 brightness"],
      ["roundtrip.comment", "# flow"],
      ["roundtrip.comment", "# block"],
      ["roundtrip.comment", "#"],
    ],
  );
  assert.equal(warnings[3].start, text.lastIndexOf("# private"));
  assert.match(warnings[3].message, /Home Assistant.*comment.*formatting/);
  assert.doesNotMatch(JSON.stringify(warnings), /private|defaults/);
});

test("managed warnings skip quoted comments, inline hashes and complete Jinja block scalars", () => {
  const text = `alias: '# Test'
other: "a # b"
url: https://example.invalid/page#anchor
description: >-
  {% if ready %}
  # title
  {{ "&name" }}
  {% endif %}
content: |
  # Header
  &anchor
  %YAML 1.2
  {{ '#' }}`;
  assert.deepEqual(managedLossWarnings(text), []);
  for (const value of ["# Test", "&name", "%YAML 1.2"])
    assert.deepEqual(managedLossWarnings("|\n" + value + "\n"), []);
});

test("a bare carriage return separates managed comments without changing offsets", () => {
  const text = "alias: test # first\r# second\r";
  assert.deepEqual(
    managedLossWarnings(text).map(({ start, end }) => text.slice(start, end)),
    ["# first", "# second"],
  );
});

test("hiding comment diagnostics preserves anchor and directive spans and save review", () => {
  const text = "%YAML 1.2\r\n---\r\n# 🌙\r\nvariables: &inputs {} # note";
  const all = managedLossWarnings(text);
  assert.deepEqual(managedLossWarnings(text, true), all);
  assert.deepEqual(
    managedLossWarnings(text, false),
    all.filter(({ code }) => code !== "roundtrip.comment"),
  );
  assert.deepEqual(managedLossWarnings("# note\nsequence: []", false), []);
  assert.deepEqual(
    findLosses(text).map(({ kind }) => kind),
    ["directive", "comment", "anchor", "comment"],
  );
});

test("a comment that is spoken for gets no second warning", () => {
  const text = "# One\nalias: Hall # Two\n";
  const [first] = managedLossWarnings(text);
  assert.deepEqual(
    managedLossWarnings(text, true, [first]).map(({ start }) => start),
    [text.indexOf("# Two")],
  );

  // Three are spoken for, two of them in one part. An anchor never is.
  const long = "# a\n# b\nx: &y 1 # c\n# d\nz: 2 # e\n";
  const at = (part: string) => long.indexOf(part);
  const parts = [
    { start: 0, end: at("\nx") },
    { start: at("&y"), end: at("&y") + 2 },
    { start: at("# d"), end: at("# d") + 3 },
  ];
  assert.deepEqual(
    managedLossWarnings(long, true, parts).map(({ start }) => start),
    ["&y", "# c", "# e"].map(at),
  );
});
