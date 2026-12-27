import assert from "node:assert/strict";
import test from "node:test";

import { templateDefinitions } from "../../../../src/editor/navigation/entities/templates.ts";
import { fakeDocument } from "../../../document.ts";

function definitions(text: string, area = "template") {
  return templateDefinitions(fakeDocument(text), area);
}

test("prefix explicit state and trigger entity unique IDs and preserve scalar ranges", () => {
  const text = `# 🏠
template kitchen:
  - unique_id: Kitchen
    switch:
      unique_id: "Main Light"
      default_entity_id: switch.lamp
    sensor:
      - unique_id: '001'
      - unique_id: '001'
      - name: "Do not guess"
        default_entity_id: sensor.example
  - triggers: [{trigger: event}]
    unique_id: hall
    binary_sensor: {unique_id: Door}
  - button: {unique_id: 123abc}`.replaceAll("\n", "\r\n");
  const result = definitions(text, "root");
  assert.deepEqual(
    result.map(({ domain, uniqueId, start, end }) => [
      domain,
      uniqueId,
      text.slice(start, end),
    ]),
    [
      ["switch", "Kitchen-Main Light", '"Main Light"'],
      ["sensor", "Kitchen-001", "'001'"],
      ["sensor", "Kitchen-001", "'001'"],
      ["binary_sensor", "hall-Door", "Door"],
      ["button", "123abc", "123abc"],
    ],
  );
  assert.equal(result[1].start, text.indexOf("'001'"));
  assert.equal(result[2].start, text.lastIndexOf("'001'"));
});

test("respect package ownership and skip unrelated scalar lookalikes", () => {
  const block = `unique_id: area
sensor:
  - unique_id: meter
    attributes:
      unique_id: fake
actions:
  - data: {unique_id: ignored}
unknown: {unique_id: extra}`;
  function nest(name: string, text: string) {
    return (
      name +
      ":\n" +
      text
        .split("\n")
        .map((line) => "  " + line)
        .join("\n")
    );
  }
  const section = nest("template power", block);
  const merged = nest("room", section);
  const home = nest("packages", merged);
  const root = nest("homeassistant", home);
  for (const [text, area] of [
    [block, "template"],
    [section, "package"],
    [merged, "packages"],
    [home, "homeassistant"],
    [root, "root"],
  ]) {
    const start = text.indexOf("meter");
    assert.deepEqual(definitions(text, area), [
      { domain: "sensor", uniqueId: "area-meter", start, end: start + 5 },
    ]);
  }
  assert.deepEqual(definitions(section, "script"), []);
  assert.deepEqual(definitions(merged, "package"), []);
  assert.deepEqual(templateDefinitions(fakeDocument(root), undefined), []);
});

test("reject ambiguous entity IDs and never fall back to a bare ID for an unknown prefix", () => {
  for (const id of [
    "null",
    "true",
    "no",
    "on",
    "12:30",
    "2026-03-05",
    "1",
    "''",
    "'{{ dynamic }}'",
    "!secret private",
    "[name]",
    "&ref name",
    "|\n  name",
  ]) {
    assert.deepEqual(
      definitions("sensor:\n  unique_id: " + id.replaceAll("\n", "\n  ")),
      [],
      id,
    );
    assert.deepEqual(
      definitions("unique_id: " + id + "\nsensor: {unique_id: bare}"),
      [],
      id,
    );
  }
  for (const invalid of [
    "unique_id: prefix\nsensor: {name: Example}",
    "sensor: {unique_id: first, unique_id: second}",
    "use_blueprint: {path: a.yaml}\nsensor: {unique_id: fake}",
    "sensor: !include sensors.yaml",
  ]) {
    assert.deepEqual(definitions(invalid), []);
  }
  assert.equal(definitions("sensor: {unique_id: 'on'}")[0].uniqueId, "on");
});
