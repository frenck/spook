import assert from "node:assert/strict";
import test from "node:test";

import { project } from "../../../../src/editor/configuration/project.ts";

const dashboard = `views:
  - title: 👻
    theme: 'Hall 👻'
    cards:
      - type: button
        theme: Night
      - type: custom:opaque
        theme: Night
      - type: button
        theme: !secret Night
`;
const config = `homeassistant:
  packages: !include_dir_named packages
frontend:
  themes: !include_dir_merge_named themes
lovelace:
  dashboards:
    entry-home: {mode: yaml, filename: entry.yaml}
`;
const hall =
  "frontend:\r\n  themes:\r\n    'Hall 👻': {primary-color: '#abc'}\r\n";
const files: Record<string, string> = {
  "configuration.yaml": config,
  "packages/hall.yaml": hall,
  "themes/a.yaml": "Night: {primary-color: '#123'}",
  "entry.yaml": dashboard,
};
function read(changes: Record<string, string> = {}) {
  const tree = { ...files, ...changes };
  return project({
    async list(dir) {
      const prefix = dir ? dir + "/" : "";
      const names = Object.keys(tree)
        .filter((name) => name.startsWith(prefix))
        .map((name) => name.slice(prefix.length).split("/")[0]);
      return [...new Set(names)].map((name) => ({
        name,
        directory: !(prefix + name in tree),
      }));
    },
    async read(path) {
      return tree[path];
    },
  });
}

test("package themes and merged files resolve view and card references independently", async () => {
  const data = await read();
  const { themes, locations } = data.dashboardThemes;
  assert.deepEqual(themes.map((t) => t.name).sort(), ["Hall 👻", "Night"]);
  const [definition] = locations(
    "entry.yaml",
    dashboard.indexOf("Hall"),
    "definition",
  );
  assert.equal(definition.file, "packages/hall.yaml");
  assert.equal(hall.slice(definition.start, definition.end), "'Hall 👻'");
  const [use] = locations(definition.file, definition.start + 1, "references");
  assert.equal(dashboard.slice(use.start, use.end), "Hall 👻");
  assert.equal(locations("themes/a.yaml", 1, "all").length, 2);
  assert.equal(
    locations("entry.yaml", dashboard.lastIndexOf("Night"), "definition")
      .length,
    0,
  );
});
test("duplicate definitions disable only the ambiguous name", async () => {
  const { dashboardThemes } = await read({ "themes/b.yaml": "Night: {}" });
  assert.deepEqual(
    dashboardThemes.themes.map((item) => item.name),
    ["Hall 👻"],
  );
  assert.deepEqual(
    dashboardThemes.locations(
      "entry.yaml",
      dashboard.indexOf("Night"),
      "definition",
    ),
    [],
  );
});
test("a filename-defined theme opens at the top of its file", async () => {
  const { dashboardThemes } = await read({
    "configuration.yaml": config.replace("merge_named", "named"),
    "themes/Night.yaml": "primary-color: '#ff00ff'",
  });
  const [entry] = dashboardThemes.locations(
    "entry.yaml",
    dashboard.indexOf("Night"),
    "definition",
  );
  assert.deepEqual(
    [entry.file, entry.start, entry.end],
    ["themes/Night.yaml", 0, 0],
  );
});
