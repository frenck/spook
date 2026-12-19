import assert from "node:assert/strict";
import test from "node:test";
import {
  pathAt,
  resolvePath,
} from "../../../src/editor/navigation/yaml-path.ts";

const text = [
  "alias: 🌙",
  "actions:",
  "  - action: light.turn_on",
  "    data:",
  "      brightness_pct: 43 # percent",
  "  - delay: 2",
].join("\r\n");

function selected(source: string, path: string) {
  const range = resolvePath(source, path);
  assert.ok(range);
  return source.slice(range.start, range.end);
}

test("copy a Home Assistant path at a key or value and jump from an error", () => {
  const path = "data['actions'][0]['data']['brightness_pct']";
  for (const token of ["brightness", "43", ": 43"])
    assert.equal(pathAt(text, text.indexOf(token)), path);
  assert.equal(selected(text, "Out of range @ " + path + ". Got 43"), "43");
  assert.equal(pathAt(text, text.length), "data['actions'][1]['delay']");
  assert.equal(pathAt(text, text.indexOf("- delay")), "data['actions'][1]");
  assert.equal(selected(text, 'data["actions"][1]["delay"]'), "2");
});

test("dotted, numeric, escaped and bracket-like keys stay literal", () => {
  for (const key of [
    "light.hall",
    "0",
    "a'b",
    'a"b',
    "a\\'b",
    "a\nb",
    "data['x']",
    "__proto__",
    "",
  ]) {
    const source = `fields: {${JSON.stringify(key)}: [one, two]}`;
    const path = pathAt(source, source.indexOf("two"));
    assert.ok(path);
    assert.equal(selected(source, path), "two");
  }
  assert.equal(
    selected('fields: { "a\\\"b": test }', `data['fields']['a"b']`),
    "test",
  );
});

test("select the key or dash for an empty value", () => {
  assert.equal(selected("alias: # TODO", "data['alias']"), "alias");
  assert.equal(selected("actions:\n  -\n", "data['actions'][0]"), "-");
  assert.equal(pathAt("# comment", 4), undefined);
});

test("reject malformed and ambiguous paths without jumping to a prefix", () => {
  for (const path of [
    "",
    "actions[0]",
    "other.data[0]",
    "data['actions'] [1]",
    "data['actions'][x]",
    "data['actions'][0].data",
    "data['actions'][1+1]",
    "data['actions'][0]['delay'",
    "data['actions'][00]",
    "data['actions'][1] or data['actions'][0]",
    "data['actions'][1][0]",
    "data['actions']['0']",
    "data['actions'][2]",
    "data['actions'][1]['action']",
  ])
    assert.throws(() => resolvePath(text, path), Error, path);
});

test("never follow aliases or guess across duplicate keys and broken syntax", () => {
  assert.throws(
    () => resolvePath("a: &a {b: ok}\nc: *a", "data['c']['b']"),
    /current draft/,
  );
  const duplicate = "a: 1\na: 2";
  assert.throws(() => resolvePath(duplicate, "data['a']"), /duplicate/);
  assert.throws(() => pathAt(duplicate, 0), /duplicate/);
  assert.throws(() => resolvePath("a: [", "data['a']"), /syntax/);
});
