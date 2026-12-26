import assert from "node:assert/strict";
import test from "node:test";

import { parseDocument } from "yaml";

import { themeDeclarations } from "../../../../src/editor/configuration/dashboard-source/theme-declarations.ts";

function read(text: string, area?: string, path = "configuration.yaml") {
  const doc = parseDocument(text, { logLevel: "error", uniqueKeys: false });
  assert.deepEqual(doc.errors, []);
  return themeDeclarations(doc.contents, area, path);
}

test("theme declarations retain duplicate names and exact YAML key spans", () => {
  const source = `frontend:
  themes:
    "Room 🌙":
      primary-color: '#AbC'
      modes:
        dark: {primary-color: '#123456'}
        light: {}
        other: {}
homeassistant:
  packages:
    cabin:
      frontend cabin:
        themes:
          "Room 🌙": {}
          "Room 🌙": {primary-color: var(--red)}
`.replaceAll("\n", "\r\n");
  const entries = read(source, "root");
  assert.deepEqual(
    entries.map(({ start, end }) => [start, source.slice(start, end)]),
    [...source.matchAll(/"Room 🌙"/g)].map((match) => [match.index, match[0]]),
  );
  assert.deepEqual(
    entries.map(({ name }) => name),
    Array(3).fill("Room 🌙"),
  );
  assert.deepEqual(entries[0].modes, ["light", "dark"]);
  assert.deepEqual(entries[0].colors, [
    { label: "Light", color: "#AbC" },
    { label: "Dark", color: "#123456" },
  ]);
  assert.deepEqual(entries[2].colors, []);
});

test("named themes use the filename stem while other files need section ownership", () => {
  const body = "{primary-color: '#ABC'}";
  const themes = "{Porch: " + body + "}";
  const frontend = "{themes: " + themes + "}";
  const pkg = "{frontend: " + frontend + "}";
  assert.deepEqual(read(body, "themes:named", "themes/Porch.night.yaml"), [
    {
      name: "Porch.night",
      start: 0,
      end: 0,
      modes: [],
      colors: [{ label: "Primary", color: "#ABC" }],
    },
  ]);
  for (const [area, text] of [
    ["themes", themes],
    ["frontend", frontend],
    ["package", pkg],
    ["packages", "porch: " + pkg],
  ])
    assert.equal(read(text, area)[0].name, "Porch");
  assert.deepEqual(read(pkg), []);
  assert.deepEqual(read(pkg, "dashboard"), []);
  assert.deepEqual(read("variables: " + pkg, "root"), []);
});

test("avoid shared or tagged mappings and never preview a secret as a color", () => {
  const source = `Base: &base {primary-color: '#111'}
Copy: *base
Merged: {<<: *base, primary-color: '#222'}
Secret: !include settings.yaml
Local:
  primary-color: '#333'
  modes:
    light: {primary-color: !secret '#444'}
    dark: &shared {primary-color: '#555'}
`;
  const result = read(source, "themes");
  assert.deepEqual(
    result.map(({ name, modes, colors }) => ({ name, modes, colors })),
    [{ name: "Local", modes: ["light"], colors: [] }],
  );
  assert.deepEqual(read("frontend: &shared {themes: {House: {}}}", "root"), []);
  assert.deepEqual(read("!include theme.yaml", "themes:named", "foo.yaml"), []);
});
