import assert from "node:assert/strict";
import test from "node:test";

import { parseDocument } from "yaml";

import { themeColorOffsets } from "../../../src/editor/yaml/theme-colors.ts";

function check(text: string, area: string | undefined, values: string[]) {
  const doc = parseDocument(text, { stringKeys: true, logLevel: "error" });
  assert.deepEqual(doc.errors, []);
  assert.deepEqual(
    [...themeColorOffsets(doc.contents, area)],
    values.map((value) => text.indexOf(value)),
    text,
  );
}

test("theme variables resolve through configuration sections and named includes", () => {
  const body = "{primary-color: '#abc', ha-card-background: \"#fff\"}";
  const themes = "{Porch: " + body + "}";
  const frontend = "{themes: " + themes + "}";
  const pkg = "{frontend: " + frontend + "}";
  const packages = "{lights: " + pkg + "}";
  const home = "{packages: " + packages + "}";
  for (const [area, text] of [
    ["themes:named", body],
    ["themes", themes],
    ["frontend", frontend],
    ["package", pkg],
    ["packages", packages],
    ["homeassistant", home],
    [undefined, "homeassistant: " + home],
    ["root", "frontend porch: " + frontend],
  ] as const)
    check(text, area, ["'#abc'", '"#fff"']);
  check(pkg, "automation", []);
  check("data: " + pkg, "root", []);
  check(themes, "themes:named", []);
});

test("collect only direct colors and light or dark mode overrides", () => {
  check(
    `Porch:
  primary-color-light: red
  ha-color-primary-50: '#112'
  ha-card-border-width: '#999'
  codemirror-font-size: '#998'
  unrelated: {accent-color: '#997'}
  modes:
    light:
      ha-color-fill-neutral-loud-hover: '#123'
      codemirror-variable-2: '#456'
    dark:
      lovelace-background: '#789'
      codemirror-string2: '#321'
      modes: {light: {primary-color: '#777'}}
    other: {accent-color: '#666'}
`,
    "themes",
    ["red", "'#112'", "'#123'", "'#456'", "'#789'", "'#321'"],
  );
});

test("skip shared or tagged mappings, keys, values and merged parents", () => {
  check(
    `Shared: &shared {primary-color: '#111'}
Alias: *shared
Merged: {<<: *shared, accent-color: '#222'}
Tagged: !custom {primary-color: '#333'}
Local:
  primary-color: !secret '#444'
  accent-color: &red '#555'
  border-color: *red
  &key text-color: '#666'
  ha-card-background: ['#777']
  modes: &variants {light: {accent-color: '#888'}}
  error-color: '#999'
`,
    "themes",
    ["'#999'"],
  );
  check(
    "frontend: &settings {themes: {Porch: {primary-color: red}}}",
    "root",
    [],
  );
  check(
    "frontend: {<<: *shared, themes: {Porch: {primary-color: red}}}",
    "root",
    [],
  );
});
