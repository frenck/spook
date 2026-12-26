import assert from "node:assert/strict";
import { test } from "node:test";

import { parseDocument } from "yaml";

import { aliasAnalysis } from "../../../../src/editor/yaml/anchors/aliases.ts";

function choices(source: string) {
  const cursor = source.indexOf("⌖");
  const text = source.replace("⌖", "");
  const { choices } = aliasAnalysis(parseDocument(text), cursor);
  return choices.map(({ name, start, end }) => [name, text.slice(start, end)]);
}
test("a partial alias only suggests earlier, unambiguous definitions in this document", () => {
  const text =
    "a: &room 1\nb: &bad 2\nc: &bad 3\nd: &outer [*ro⌖om]\ne: &next true";
  assert.deepEqual(choices(text), [["room", "room"]]);
  assert.deepEqual(choices("a: &room 1\nb: *⌖"), [["room", ""]]);
});
test("distinguish a merge, a merge list and an ordinary value", () => {
  const base = "room: &room {key: on}\nvalue: &v 1\nlist: &all [*room]\n";
  assert.deepEqual(choices(base + "<<: *⌖"), [
    ["room", ""],
    ["all", ""],
  ]);
  assert.deepEqual(choices(base + "<<: [*⌖]"), [["room", ""]]);
  assert.deepEqual(choices(base + "'<<': *⌖"), [
    ["room", ""],
    ["v", ""],
    ["all", ""],
  ]);
});
test("quoted values, comments, block scalars and arithmetic never offer aliases", () => {
  for (const value of ["'*⌖'", "|\n  *⌖", "1 # *⌖", "2*⌖"])
    assert.deepEqual(choices("a: &yes 1\nb: " + value), []);
});
test("flag only invalid alias uses with precise UTF-16 ranges", () => {
  const text =
    "name: '👻'\r\nfirst: *later\r\nsecond: &later 1\r\nthird: &self [*self]\r\n<<: *later\r\nother: *later\r\n";
  const { issues } = aliasAnalysis(parseDocument(text));
  assert.deepEqual(
    issues.map(({ start, end }) => text.slice(start, end)),
    ["*later", "*self", "*later"],
  );
  assert.match(issues[0].message, /earlier/);
  assert.match(issues[1].message, /enclosing/);
  assert.match(issues[2].message, /merge/);
});
