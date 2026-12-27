import assert from "node:assert/strict";
import test from "node:test";

import { parseDocument } from "yaml";

import { scenes } from "../../../../src/editor/configuration/authoring/scenes.ts";

function analyze(text: string) {
  const doc = parseDocument(text, { stringKeys: true, logLevel: "error" });
  return scenes({ domain: "scene", text, node: doc.get("scene", true) });
}

test("scene names and explanations use file offsets, including in packages", () => {
  const text = `scene:
  - name: Movie
    entities:
      light.tv: off
      light.desk:
        state: "on"
        brightness: 10
  - name: Morning
    entities: {switch.coffee: true}
`;
  const result = analyze(text);
  assert.deepEqual(result.issues, []);
  assert.deepEqual(
    result.symbols.map((s) => s.label),
    ["Movie", "Morning"],
  );
  assert.equal(result.symbols[1].start, text.indexOf("name: Morning"));
  assert.deepEqual(
    result.fields.map((f) => text.slice(f.start, f.end)),
    ["name", "entities", "state", "name", "entities"],
  );
});

test("scene and entity keys are offered only at their own indentation", () => {
  const text =
    "scene:\n  - name: Night\n    \n    entities:\n      light.desk:\n        brightness: 10\n        ";
  const result = analyze(text);
  assert.deepEqual(
    result.suggestions(text.indexOf("    \n") + 4).map((s) => s.key),
    ["id", "icon", "metadata"],
  );
  assert.deepEqual(result.suggestions(text.indexOf("light")), []);
  assert.deepEqual(
    result.suggestions(text.length).map((s) => s.key),
    ["state"],
  );
  const start = "scene:\n  - name: Day\n    entities: {}\n  - na";
  assert.ok(
    analyze(start)
      .suggestions(start.length)
      .some((s) => s.key === "name" && s.description),
  );
});

test("scene problems mark the offending keys and state values", () => {
  const text = `scene:
  - name: Evening
    entities:
      light.desk: {brightness: 42}
      fan.office: [23]
      typo: "off"
  - entities: {}
  - name: Empty
    entities: []
`;
  assert.deepEqual(
    analyze(text).issues.map((i) => text.slice(i.start, i.end)),
    ["light.desk", "[23]", "typo", "entities", "entities"],
  );
});

test("respect other platforms, includes, aliases and merges", () => {
  const result = analyze(`scene:
  - platform: other
  - !include room.yaml
  - name: Day
    entities: !include entities.yaml
  - platform: homeassistant
    states:
      - name: Evening
        entities:
          light.tv: &off "off"
          light.desk: *off
          light.room: {<<: *defaults}
`);
  assert.deepEqual(result.issues, []);
  assert.deepEqual(
    result.symbols.map((s) => s.label),
    ["Day", "Evening"],
  );
});

test("a date without quotes is a name too", () => {
  const text =
    "%YAML 1.1\n---\nscene:\n  - name: 2024-01-02\n    entities: {}\n";
  const { issues, symbols } = analyze(text);
  assert.deepEqual(issues, []);
  assert.equal(symbols.length, 1);
});

test("suggest the keys of the scene that a line is in", () => {
  const keysAt = (source: string) => {
    const offset = source.indexOf("⌖");
    return analyze(source.replace("⌖", ""))
      .suggestions(offset)
      .map(({ key }) => key);
  };
  // Not the ones the scene above it has no value for.
  assert.deepEqual(keysAt("scene:\n  - name: Day\n  - ⌖\n    id: evening\n"), [
    "name",
    "entities",
    "icon",
    "metadata",
  ]);
  assert.ok(keysAt("scene:\n  - id: day\n  - ⌖").includes("id"));
  // The dashes of a list can be right below its key.
  assert.deepEqual(
    keysAt("scene:\n  - name: Day\n    metadata:\n    ⌖\n    - a\n"),
    [],
  );
});
