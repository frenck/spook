import assert from "node:assert/strict";
import test from "node:test";

import { helperDefinitions } from "../../../../src/editor/navigation/entities/helpers.ts";
import { fakeDocument } from "../../../document.ts";

function definitions(text: string, area = "root", path = "configuration.yaml") {
  return helperDefinitions(fakeDocument(text), area, path);
}

test("select the registry key for each YAML helper without using the display name", () => {
  const text = `# 👻
input_boolean:
  'on': {name: Lamp}
input_button:
  push:
input_datetime:
  date: {has_date: true}
input_number:
  level: {min: 0, max: 1}
input_select:
  room: {options: [study]}
input_text:
  text_box: {initial: !secret private}
timer:
  kitchen:
counter:
  total: {}
group:
  ignored: {entities: []}
`.replaceAll("\n", "\r\n");
  assert.deepEqual(
    definitions(text).map(({ domain, uniqueId, start, end }) => [
      domain,
      uniqueId,
      text.slice(start, end),
    ]),
    [
      ["input_boolean", "on", "'on'"],
      ["input_button", "push", "push"],
      ["input_datetime", "date", "date"],
      ["input_number", "level", "level"],
      ["input_select", "room", "room"],
      ["input_text", "text_box", "text_box"],
      ["timer", "kitchen", "kitchen"],
      ["counter", "total", "total"],
    ],
  );
});

test("retain offsets and ambiguous duplicate candidates across packages", () => {
  for (const [area, prefix] of [
    [
      "root",
      "homeassistant:\n  packages:\n    lights:\n      timer:\n        ",
    ],
    ["homeassistant", "packages:\n  lights:\n    timer:\n      "],
    ["packages", "lights:\n  timer:\n    "],
    ["package", "timer:\n  "],
    ["timer", ""],
  ]) {
    assert.deepEqual(definitions(prefix + "count_down: {}", area), [
      {
        domain: "timer",
        uniqueId: "count_down",
        start: prefix.length,
        end: prefix.length + 10,
      },
    ]);
  }
  assert.equal(
    definitions("a: {timer: {test: {}}}\nb: {timer: {test: {}}}", "packages")
      .length,
    2,
  );
  assert.deepEqual(definitions("timer: {test: {}}", "automation"), []);
});

test("named directory includes use the filename stem, including empty files", () => {
  assert.deepEqual(definitions("", "timer:named", "nested/kitchen.yaml"), [
    { domain: "timer", uniqueId: "kitchen", start: 0, end: 0 },
  ]);
  const text = "# 👻\nname: Lamp";
  assert.deepEqual(definitions(text, "input_boolean:named", "folder/on.yaml"), [
    {
      domain: "input_boolean",
      uniqueId: "on",
      start: text.indexOf("name"),
      end: text.length,
    },
  ]);
  for (const path of [
    "bad-name.yaml",
    "secrets.yaml",
    "invalid.yml",
    "bad.path.yaml",
  ])
    assert.deepEqual(definitions(text, "timer:named", path), []);
  assert.deepEqual(
    definitions("!include file.yaml", "counter:named", "test.yaml"),
    [],
  );
});

test("skip shared, malformed, opaque and unrelated declarations", () => {
  for (const text of [
    "timer: &ref {lamp: {}}",
    "timer: !include timers.yaml",
    "timer: {on: {}, 001: {}, lamp__one: {}, Lamp: {}}",
    "timer: {lamp: !secret hidden}",
    "timer: {lamp: {id: other}}",
    "timer: {lamp: {}, lamp: {}}",
    "timer: {lamp: {}, <<: *other}",
    "timer: {lamp: &ref {}, other: *ref}",
    "script: {timer: {lamp: {}}}",
    "timer other: {lamp: {}}",
    "homeassistant: {packages: &a {rooms: {timer: {lamp: {}}}}}",
    "timer: {lamp: [",
    "input_number: {lamp: null}",
  ])
    assert.deepEqual(definitions(text), [], text);
});
