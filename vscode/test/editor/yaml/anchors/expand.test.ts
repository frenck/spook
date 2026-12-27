import assert from "node:assert/strict";
import test from "node:test";

import type { Place } from "../../../../src/editor/yaml/anchors/content.ts";
import {
  expandAlias,
  expandAll,
} from "../../../../src/editor/yaml/anchors/expand.ts";

// The cursor is at ¦.
function one(marked: string, place: Place = "file") {
  const at = marked.indexOf("¦");
  return expandAlias(marked.replace("¦", ""), at, place);
}

test("write out one alias, and keep its anchor for the others", () => {
  assert.deepEqual(
    one("a: &x\n  k: 1\n  l: &y [1, 2]\nb: *¦x # why\nc: [*x, *y]\n"),
    {
      name: "x",
      text: "a: &x\n  k: 1\n  l: &y [1, 2]\nb: # why\n  k: 1\n  l: [1, 2]\nc: [*x, *y]\n",
    },
  );
  assert.equal(
    one("a: &x 1\nb: *¦x # why\nc: *x\n")?.text,
    "a: &x 1\nb: 1 # why\nc: *x\n",
  );
  assert.equal(
    one("a: &x !secret key\nb: *¦x\n")?.text,
    "a: &x !secret key\nb: !secret key\n",
  );
});

test("a merge adds its keys, and the ones already there win", () => {
  assert.equal(
    one("a: &x\n  k: 1\n  l: 2\nb:\n  <<: *¦x # why\n  l: 3\n")?.text,
    "a: &x\n  k: 1\n  l: 2\nb:\n  # why\n  k: 1\n  l: 3\n",
  );
  // The first mapping in a list wins from the ones behind it.
  assert.equal(
    one(
      'a: &x {k: 1, "l":2, m}\nb: &y {k: 5, n: 1}\nc:\n  <<: [*x, *¦y]\n  z: 0\n',
    )?.text,
    'a: &x {k: 1, "l":2, m}\nb: &y {k: 5, n: 1}\nc:\n  k: 1\n  "l": 2\n  m:\n  n: 1\n  z: 0\n',
  );
  assert.equal(
    one("a: &x\n  k: 1\nb:\n  <<: *¦x\n  k: 2\n")?.text,
    "a: &x\n  k: 1\nb:\n  k: 2\n",
  );
  assert.equal(
    one("a: &x\n  k: 1\nb:\n  - <<: *¦x\n    k: 2\n")?.text,
    "a: &x\n  k: 1\nb:\n  - k: 2\n",
  );
});

test("write out everything a draft cannot keep", () => {
  assert.equal(
    expandAll(
      "a: &x\n  k: 1\n  l: &y [1, 2]\nc:\n  - *x # why\n  - *y\n  - <<: *x\n    z: 1\nd: {<<: *x, q: 1}\n",
    ),
    "a:\n  k: 1\n  l: [1, 2]\nc:\n  - # why\n    k: 1\n    l: [1, 2]\n  - [1, 2]\n" +
      "  - k: 1\n    l: [1, 2]\n    z: 1\nd:\n  k: 1\n  l: [1, 2]\n  q: 1\n",
  );
  // An anchor nobody uses goes too.
  assert.equal(expandAll("- &x\n  a: 1\n"), "-\n  a: 1\n");
  assert.equal(expandAll("a: 1 # &x\n"), undefined);
});

test("text keeps its lines and its own indentation", () => {
  assert.equal(
    expandAll("a: &x |\n  one\n    two\nb:\n  c: *x # why\n  d:\n    - *x\n"),
    "a: |\n  one\n    two\nb:\n  c: | # why\n    one\n      two\n" +
      "  d:\n    - |\n      one\n        two\n",
  );
});

test("lines between brackets open the brackets", () => {
  assert.equal(
    expandAll("a: &x\n  - 1\n  - 2\nb: [*x, 3]\n"),
    "a:\n  - 1\n  - 2\nb:\n  - - 1\n    - 2\n  - 3\n",
  );
  // Text over several lines goes in quotes there.
  assert.equal(
    expandAll("a: &x |\n  one\n  two\nb: [*x, 3]\n"),
    'a: |\n  one\n  two\nb: ["one\\ntwo\\n", 3]\n',
  );
});

test("stop at YAML that is wrong or grows without end", () => {
  assert.equal(expandAll("a: *x\n"), undefined);
  assert.equal(expandAll("a: &x [*x]\n"), undefined);
  assert.equal(one("a: &x 1\nb: ¦2\n"), undefined);
  let bomb = "a0: &a0 [1, 1]\n";
  for (let level = 1; level < 30; level++)
    bomb += `a${level}: &a${level} [*a${level - 1}, *a${level - 1}]\n`;
  assert.equal(expandAll(bomb), undefined);
});

test('a merge in a file knows that on and "on" are two keys', () => {
  const base = (key: string) => `a: &x {${key}: 1}\nb:\n  <<: *¦x\n`;
  // Home Assistant has both keys here. Next to each other they look the same,
  // so nothing is written out, and no key is lost.
  for (const [inherited, own] of [
    ["on", '"on"'],
    ['"on"', "on"],
    ["1", '"1"'],
    ["null", '"null"'],
  ])
    assert.equal(one(base(inherited) + `  ${own}: 2\n`), undefined, inherited);

  // These are one key, so its own value wins.
  for (const [inherited, own] of [
    ["on", "yes"],
    ["on", "1"],
    ["0x1", "1"],
    ["name", '"name"'],
  ])
    assert.equal(
      one(base(inherited) + `  ${own}: 2\n`)?.text,
      `a: &x {${inherited}: 1}\nb:\n  ${own}: 2\n`,
      inherited,
    );

  // In a draft, every key is text.
  assert.equal(
    one(base("on") + '  "on": 2\n', "draft")?.text,
    'a: &x {on: 1}\nb:\n  "on": 2\n',
  );
});

test("merges of merges are worked out once for each mapping", () => {
  let text = "m0: &m0\n  k: 1\n";
  for (let level = 1; level <= 60; level++)
    text += `m${level}: &m${level}\n  <<: [*m${level - 1}, *m${level - 1}]\n`;
  assert.equal(
    one(text + "last:\n  <<: *¦m60\n")?.text,
    text + "last:\n  k: 1\n",
  );
});

test("a merge that Home Assistant refuses is left alone", () => {
  assert.equal(one("a: &x\n  <<: *x\n  k: 1\nb: *¦x\n"), undefined);
  assert.equal(
    one("a: &x {k: 1}\nb: &y [*x]\nc:\n  <<: [*¦x, *y]\n"),
    undefined,
  );
});
