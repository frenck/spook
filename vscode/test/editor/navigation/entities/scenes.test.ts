import assert from "node:assert/strict";
import test from "node:test";

import { sceneDefinitions } from "../../../../src/editor/navigation/entities/scenes.ts";

function definitions(text: string, area = "scene", path = "scenes.yaml") {
  return sceneDefinitions({ version: 1, getText: () => text }, area, path);
}

test("preserve literal IDs, duplicates and UTF-16 ranges for included scenes", () => {
  const text = [
    "# 👻",
    "- id: '0003'",
    "  name: Film",
    "  entities: {light.room: off}",
    '- {id: "Kitchen evening", name: Dinner, entities: {}}',
    "- {id: 12345678901234567895, name: Bed, entities: {}}",
    "- {id: 123xyz, name: Bath, entities: {}}",
    "- {id: '0003', name: Duplicate, entities: {}}",
  ].join("\r\n");
  const items = definitions(text);
  assert.deepEqual(
    items.map(({ domain, uniqueId, start, end }) => [
      domain,
      uniqueId,
      text.slice(start, end),
    ]),
    [
      ["scene", "0003", "'0003'"],
      ["scene", "Kitchen evening", '"Kitchen evening"'],
      ["scene", "12345678901234567895", "12345678901234567895"],
      ["scene", "123xyz", "123xyz"],
      ["scene", "0003", "'0003'"],
    ],
  );
  assert.equal(items[0].start, text.indexOf("'0003'"));
  assert.equal(items[4].start, text.lastIndexOf("'0003'"));
});

test("follow labeled sections in inline packages and owned includes", () => {
  const scene = "{id: movie, name: Film, entities: {}}";
  const section = "scene media: " + scene;
  const packages = "room:\n  " + section;
  const home = "packages:\n  " + packages.replaceAll("\n", "\n  ");
  const root = "homeassistant:\n  " + home.replaceAll("\n", "\n  ");
  for (const [area, text] of [
    ["scene", scene],
    ["root", section],
    ["package", section],
    ["packages", packages],
    ["homeassistant", home],
    ["root", root],
  ]) {
    const start = text.indexOf("movie");
    assert.deepEqual(definitions(text, area), [
      { domain: "scene", uniqueId: "movie", start, end: start + 5 },
    ]);
  }
  assert.deepEqual(definitions(packages, "package"), []);
  assert.deepEqual(definitions(section, "script"), []);
  assert.deepEqual(definitions(section, "root", "rooms/secrets.yaml"), []);
  assert.deepEqual(
    sceneDefinitions(
      { version: 1, getText: () => section },
      undefined,
      "configuration.yaml",
    ),
    [],
  );
});

test("only the built-in platform owns scenes beneath states", () => {
  const text = `scene:
  - platform: homeassistant
    states:
      - id: dinner
        name: Dinner
        entities: {}
  - platform: other
    id: ignore
    states: [{id: wrong}]
  - platform: !secret which
    states: [{id: also_wrong}]
script:
  unrelated:
    sequence:
      - data: {scene: {id: ignored}}`;
  assert.deepEqual(
    definitions(text, "root").map((d) => d.uniqueId),
    ["dinner"],
  );
});

test("omit absent, ambiguous and nonliteral IDs and never infer identity from a filename", () => {
  for (const id of [
    "''",
    "null",
    "on",
    "true",
    "0011",
    "12:30",
    "2015-03-04",
    "!secret private",
    "&shared name",
    "*alias",
    "'{{ name }}'",
    "[item]",
    "|\n  block",
  ]) {
    assert.deepEqual(
      definitions("name: Home\nentities: {}\nid: " + id),
      [],
      id,
    );
  }
  for (const text of [
    "name: Home\nunique_id: other\nentities: {light.hall: {id: guessed}}",
    "id: x\nid: y",
    "id: x\nother: [",
    "- &shared {id: x}",
    "!secret id: private",
    "- <<: *base\n  id: x",
  ])
    assert.deepEqual(definitions(text), [], text);
  assert.deepEqual(
    definitions(
      "name: Movie\nentities: {}",
      "scene:named",
      "scenes/movie.yaml",
    ),
    [],
  );
});
