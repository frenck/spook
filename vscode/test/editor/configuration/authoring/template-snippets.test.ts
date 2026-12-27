import assert from "node:assert/strict";
import test from "node:test";

import { parse, parseDocument } from "yaml";

import { templateSnippets } from "../../../../src/editor/configuration/authoring/template-snippets.ts";
import { instancePosition } from "../../../../src/editor/configuration/blueprints/usage.ts";

function snippets(source: string, area = "root") {
  const offset = source.indexOf("⌖");
  const text = source.replace("⌖", "");
  return templateSnippets(text, offset, area).map(
    ({ label, start, insert }) => ({
      label,
      // Every ID is another one.
      output:
        text.slice(0, start) +
        insert.replace(/\w+\$RANDOM_HEX/, "NEW") +
        text.slice(offset),
    }),
  );
}

test("replace only the partial key and align entity fields under the name", () => {
  const [sensor, binary] = snippets("template:\n  - se⌖");
  assert.equal(
    sensor.output,
    [
      "template:",
      "  - sensor:",
      '      - name: "${1:Sensor name}"',
      "        unique_id: NEW",
      "        state: \"{{ states('${2:sensor.example}') }}\"$0",
    ].join("\n"),
  );
  assert.equal(
    binary.output,
    [
      "template:",
      "  - binary_sensor:",
      '      - name: "${1:Binary sensor name}"',
      "        unique_id: NEW",
      "        state: \"{{ is_state('${2:binary_sensor.example}', 'on') }}\"$0",
    ].join("\n"),
  );
});

test("use the template integration scope across package layouts and direct includes", () => {
  for (const [area, source] of [
    [
      "root",
      "homeassistant:\n  packages:\n    door:\n      template:\n        - ⌖",
    ],
    ["packages", "door:\n  template front:\n    - ⌖"],
    ["package", "template:\n  - ⌖\n  - sensor: []"],
    ["homeassistant", "packages:\n  door:\n    template:\n      - ⌖"],
    ["template", "-⌖"],
    ["root", "template:\n-  ⌖"],
  ]) {
    const choices = snippets(source, area);
    assert.equal(choices.length, 3, area);
    for (const { output } of choices) {
      const text = output
        .replace(/\$\{\d+:([^}]+)\}/g, "$1")
        .replace("$1", "homeassistant/test.yaml")
        .replace("$0", "");
      assert.deepEqual(parseDocument(text).errors, [], output);
    }
  }
});

test("preserve CRLF and place both blueprint tab stops where input completions work", () => {
  const { output } = snippets(
    "hall:\r\n  template:\r\n    - use_⌖",
    "packages",
  )[2];
  assert.equal(
    output,
    "hall:\r\n  template:\r\n    - use_blueprint:\r\n        path: $1\r\n        input:\r\n          $0\r\n      unique_id: NEW",
  );
  const empty = output.replace("$1", "").replace("$0", "");
  assert.equal(
    instancePosition(empty, output.indexOf("$1"), "packages")?.kind,
    "path",
  );
  assert.equal(parse(empty).hall.template[0].unique_id, "NEW");
  const path = empty.replace(
    "path: ",
    "path: homeassistant/inverted_binary_sensor.yaml",
  );
  const input = path.indexOf("\r\n      unique_id");
  assert.equal(instancePosition(path, input, "packages")?.kind, "input");
});

test("skip unrelated lists, existing blocks, comments, values and malformed YAML", () => {
  for (const source of [
    "template:\n  ⌖",
    "template:\n  - sensor:\n      - ⌖",
    "template:\n  - triggers:\n      - ⌖",
    "template:\n  - variables:\n      data:\n        - ⌖",
    "template:\n  - ⌖\n    # existing block\n    variables: {}",
    "template:\n  - sen⌖sor:",
    "template:\n  - ⌖ # comment",
    "template:\n  -no_space⌖",
    "template: !custom\n  - ⌖",
    "note: |\n  template:\n    - ⌖",
    "scene:\n  - ⌖",
    "template:\n  - ⌖\nother: [",
  ])
    assert.deepEqual(snippets(source), [], source);
  assert.deepEqual(snippets("template:\n  - ⌖", "fragment"), []);
});
