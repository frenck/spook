import assert from "node:assert/strict";
import test from "node:test";

import {
  lineAround,
  pathPosition,
} from "../../../src/editor/blueprints/paths.ts";

function path(source: string) {
  const offset = source.indexOf("¦");
  const text = source.replace("¦", "");
  return pathPosition(lineAround(text, offset));
}

test("read the completed directories with the same escapes as the YAML scalar", () => {
  assert.equal(path('  path: "a\\"b/¦"')?.directory, 'a"b/');
  assert.equal(path("  path: 'a''b/¦'")?.directory, "a'b/");
  assert.equal(path("  path: éclair/sub fol¦")?.directory, "éclair/");
});

test("reject escaped traversal, unfinished escapes, trailing tokens and comments", () => {
  for (const value of [
    '"a/\\u002e./¦"',
    '"foo\\¦"',
    "'done' # note¦",
    "file¦.yaml",
    "\"partial¦'",
    "# comment¦",
    "a/../¦",
  ])
    assert.equal(path("  path: " + value), undefined, value);
});
