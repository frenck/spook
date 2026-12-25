import assert from "node:assert/strict";
import test from "node:test";

import { authoring } from "../../../../src/editor/configuration/authoring/analysis.ts";
import { fakeDocument } from "../../../document.ts";

function suggest(source: string, area = "root") {
  const offset = source.indexOf("⌖");
  const text = source.replace("⌖", "");
  const result = authoring(fakeDocument(text), area, "helpers.yaml")
    .map((section) => section.values?.(offset))
    .find(Boolean);
  return (
    result?.items.map(
      ({ insert }) =>
        text.slice(0, result.start) + insert + text.slice(result.end),
    ) ?? []
  );
}

test("initial choices come only from the current helper and preserve YAML strings", () => {
  const start =
    "input_select porch:\r\n  other:\r\n    options: [wrong]\r\n  mode:\r\n    options: [\"on\", '01', Away, Away, !secret hidden, 'Night: dim']\r\n    initial: ";
  assert.deepEqual(
    suggest(start + "'o⌖' # keep"),
    ['"on"', '"01"', "Away", '"Night: dim"'].map(
      (value) => start + value + " # keep",
    ),
  );
});

test("supports a single named helper, directory mappings and nested packages", () => {
  assert.deepEqual(suggest("mode: b⌖", "input_number:named"), [
    "mode: slider",
    "mode: box",
  ]);
  assert.deepEqual(suggest("message:\n  mode: ⌖", "input_text"), [
    "message:\n  mode: text",
    "message:\n  mode: password",
  ]);
  const start =
    "homeassistant:\n  packages:\n    hall:\n      timer:\n        door:\n          restore: ";
  assert.deepEqual(suggest(start + "⌖"), [start + "true", start + "false"]);
});

test("booleans are inserted as literals, including customization", () => {
  for (const [area, key] of [
    ["input_boolean", "initial"],
    ["input_datetime", "has_date"],
    ["input_datetime", "has_time"],
    ["counter", "restore"],
    ["group", "all"],
    ["customize", "assumed_state"],
    ["customize_domain", "assumed_state"],
    ["customize_glob", "assumed_state"],
  ]) {
    assert.deepEqual(suggest(key + ': "⌖"', area + ":named"), [
      key + ": true",
      key + ": false",
    ]);
  }
});

test("do not rewrite references, comments, other fields or incomplete suffixes", () => {
  for (const value of [
    "!secret b⌖",
    "&anchor b⌖",
    "*alias⌖",
    "# b⌖",
    "⌖# note",
    "bo⌖x",
    "|\n  b⌖",
    "{{ x }}⌖",
    "\n  b⌖",
    "⌖\n  ''",
  ])
    assert.deepEqual(
      suggest("mode: " + value, "input_number:named"),
      [],
      value,
    );
  for (const text of [
    "input_select:\n  choice:\n    options: !include list.yaml\n    initial: ⌖",
    "input_text:\n  name:\n    initial: ⌖",
    "script:\n  test:\n    mode: ⌖",
    "input_text:\n  test:\n    name: |\n      mode: ⌖",
  ])
    assert.deepEqual(suggest(text), [], text);
});
