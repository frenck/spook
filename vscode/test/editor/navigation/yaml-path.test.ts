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
    selected('fields: { "a\\"b": test }', `data['fields']['a"b']`),
    "test",
  );
});

test("select the key or dash for an empty value", () => {
  assert.equal(selected("alias: # TODO", "data['alias']"), "alias");
  assert.equal(selected("actions:\n  -\n", "data['actions'][0]"), "-");
  assert.equal(pathAt("# comment", 4), undefined);
});

test("copy at the end of an inline collection or alias without claiming the next block", () => {
  const source = [
    "conditions: []",
    "actions:",
    "  - action: light.turn_on",
    "    target: &room {entity_id: light.hall}",
    "  - action: light.turn_off",
    "    target: *room # shared",
    "",
  ].join("\r\n");
  for (const [value, expected] of [
    ["[]", "data['conditions']"],
    ["{entity_id: light.hall}", "data['actions'][0]['target']"],
    ["*room", "data['actions'][1]['target']"],
  ]) {
    const path = pathAt(source, source.indexOf(value) + value.length);
    assert.equal(path, expected);
    assert.equal(selected(source, expected), value);
  }
  assert.equal(
    pathAt(source, source.indexOf("- action: light.turn_off")),
    "data['actions'][1]",
  );
  const siblings = "first:\n  name: Hall\nsecond: []";
  assert.equal(pathAt(siblings, siblings.indexOf("second")), "data['second']");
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

test("copy full paths from Home Assistant tags without following references", () => {
  const source =
    "- alias: 👻\r\n  actions:\r\n    - !include actions.yaml\r\n  variables:\r\n    name: !secret name_key\r\n";
  const actions = "data[0]['actions'][0]";
  const name = "data[0]['variables']['name']";
  for (const token of ["!include", "actions.yaml"])
    assert.equal(pathAt(source, source.indexOf(token) + 3), actions);
  for (const token of ["!secret", "name_key"])
    assert.equal(pathAt(source, source.indexOf(token) + 3), name);
  assert.equal(selected(source, name), "name_key");
  assert.throws(() => resolvePath(source, actions + "[0]"));
});

test("validation errors can be relative to the automation or script under the cursor", () => {
  for (const [domain, source, path] of [
    [
      "automation",
      "- alias: 👻\r\n  actions: [one]\r\n- alias: Evening\r\n  actions: [two]\r\n",
      "data['actions'][0]",
    ],
    [
      "script",
      "one:\n  sequence: [one]\ntwo:\n  sequence: [two]\n",
      "data['sequence'][0]",
    ],
    [
      undefined,
      "script:\n  one:\n    sequence: [one]\n  two:\n    sequence: [two]\n",
      "data['sequence'][0]",
    ],
  ] as const) {
    const cursor = source.lastIndexOf("two");
    const location = resolvePath(source, "Invalid value @ " + path, {
      domain,
      cursor,
    });
    assert.ok(location);
    assert.equal(source.slice(location.start, location.end), "two");
    const absolute = pathAt(source, source.indexOf("one]"))!;
    assert.equal(
      resolvePath(source, absolute, { domain, cursor })?.start,
      source.indexOf("one]"),
    );
  }
});

test("relative lookup never searches siblings or skips an existing root key", () => {
  const text =
    "actions: []\nautomation:\n  - actions: [one]\n  - triggers: [two]\n";
  for (const cursor of [text.indexOf("one"), text.indexOf("two")]) {
    assert.throws(
      () => resolvePath(text, "data['actions'][0]", { cursor }),
      /this file/,
    );
  }
  assert.throws(
    () =>
      resolvePath(text, "data['triggers'][0]", { cursor: text.indexOf("one") }),
    /this file/,
  );
});
