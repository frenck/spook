import assert from "node:assert/strict";
import test from "node:test";

import { withoutTabs } from "../../../../src/editor/yaml/rewrite/tabs.ts";

test("tabs become spaces, also when one hides the next", () => {
  for (const [text, fixed] of [
    ["a:\n\tb: 1\n\tc:\n\t\td: 2\n", "a:\n  b: 1\n  c:\n    d: 2\n"],
    [
      "a:\n\t- b: 1\n\t  c: 2\n\t- d: 1\n",
      "a:\n  - b: 1\n    c: 2\n  - d: 1\n",
    ],
    ["- a: 1\n\tb: 2\n\tc: 3\n", "- a: 1\n  b: 2\n  c: 3\n"],
    ["a:\n  -\tb: 1\n    c: 2\n", "a:\n  - b: 1\n    c: 2\n"],
    ["a: |\n\tone\n\ttwo\nb: 1\n", "a: |\n  one\n  two\nb: 1\n"],
    ["a: [1,\r\n\t2]\r\n", "a: [1,\r\n  2]\r\n"],
  ])
    assert.equal(withoutTabs(text, 2), fixed);
});

test("use the width that fits the lines around it", () => {
  assert.equal(
    withoutTabs("a:\n    b:\n        c: 1\n\td: 2\n", 2),
    "a:\n    b:\n        c: 1\n    d: 2\n",
  );
  assert.equal(withoutTabs("a:\n\tb: 1\n", 4), "a:\n    b: 1\n");
});

test("tabs in text stay, and so does YAML without a problem", () => {
  assert.equal(
    withoutTabs("a: |\n  one\n  \ttwo\nb:\n\tc: 1\n", 2),
    "a: |\n  one\n  \ttwo\nb:\n  c: 1\n",
  );
  assert.equal(withoutTabs("a: |\n  one\n  \ttwo\n", 2), undefined);
  assert.equal(withoutTabs("a:\tb\n", 2), undefined);
});
