import assert from "node:assert/strict";
import test from "node:test";
import {
  expandAlias,
  expandAll,
} from "../../../../src/editor/yaml/anchors/expand.ts";

// The cursor is at ¦.
function one(marked: string) {
  const at = marked.indexOf("¦");
  return expandAlias(marked.replace("¦", ""), at);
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
