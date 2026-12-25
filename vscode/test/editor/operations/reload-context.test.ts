import assert from "node:assert/strict";
import test from "node:test";

import {
  configuration,
  project,
} from "../../../src/editor/configuration/project.ts";
import { reloadDomains } from "../../../src/editor/operations/reload-context.ts";

async function setup(root: string, extra: Record<string, string> = {}) {
  const files: Record<string, string> = { [configuration]: root, ...extra };
  const data = await project({
    async read(path) {
      return files[path];
    },
    async list(path) {
      const prefix = path ? path + "/" : "";
      const names = new Map<string, boolean>();
      for (const file of Object.keys(files)) {
        if (!file.startsWith(prefix)) continue;
        const [name, child] = file.slice(prefix.length).split("/");
        names.set(name, !!child);
      }
      return [...names].map(([name, directory]) => ({ name, directory }));
    },
  });
  return {
    data,
    at(marker: string, path = configuration) {
      const text = files[path];
      const offset = text.indexOf(marker);
      assert.ok(offset >= 0, marker);
      return reloadDomains(data, path, offset, text);
    },
  };
}

test("choose the containing integration even for labelled keys and nested action data", async () => {
  const { at } = await setup(
    `# header 👻
automation kitchen:
  - actions:
      - action: script.run
        data:
          template: nested
script: {}
template:
  - sensor: []
custom_component: !include custom.yaml`,
    { "custom.yaml": "sensor: []" },
  );
  assert.deepEqual(await at("header"), []);
  assert.deepEqual(await at("kitchen"), ["automation"]);
  assert.deepEqual(await at("nested"), ["automation"]);
  assert.deepEqual(await at("script:"), ["script"]);
  assert.deepEqual(await at("sensor"), ["template"]);
  assert.deepEqual(await at("custom.yaml"), ["custom_component"]);
  assert.deepEqual(await at("sensor", "custom.yaml"), ["custom_component"]);
});

test("distinguish core, customization, themes and inline package scopes", async () => {
  const { at } = await setup(`homeassistant:
  name: House
  customize:
    light.desk: {}
  customize_domain: {sensor: {}}
  customize_glob: {"script.*": {}}
  packages:
    kitchen:
      input_boolean:
        cooking: {}
frontend:
  themes:
    Night: {}
  extra_module_url: []
`);
  assert.deepEqual(await at("House"), ["homeassistant"]);
  for (const marker of ["desk", "sensor", "script.*"])
    assert.deepEqual(await at(marker), ["customize"]);
  assert.deepEqual(await at("kitchen"), []);
  assert.deepEqual(await at("cooking"), ["input_boolean"]);
  assert.deepEqual(await at("Night"), ["themes"]);
  assert.deepEqual(await at("extra_module_url"), []);
});

test("resolve named and merged packages and their included integrations", async () => {
  for (const merged of [false, true]) {
    const body =
      "script: !include_dir_named ../scripts\nzone: !include ../zones.yaml\nscene: []";
    const path = "packages/test.yaml";
    const { at } = await setup("homeassistant: !include core.yaml", {
      "core.yaml":
        "packages: !include_dir_" +
        (merged ? "merge_named" : "named") +
        " packages",
      [path]: merged ? "hall:\n  " + body.replaceAll("\n", "\n  ") : body,
      "scripts/test.yaml": "sequence: []",
      "zones.yaml": "- name: Office",
    });
    assert.deepEqual(await at("scene", path), ["scene"]);
    assert.deepEqual(await at("sequence", "scripts/test.yaml"), ["script"]);
    assert.deepEqual(await at("Office", "zones.yaml"), ["zone"]);
  }
});

test("use project ownership for themes, helpers, customization and forwarded flows", async () => {
  const { data } = await setup(
    `frontend:
  themes: !include_dir_merge_named themes
homeassistant:
  customize_glob: !include custom.yaml
automation: !include rules.yaml
input_select: !include helpers.yaml`,
    {
      "themes/blue.yaml": "Blue: {}",
      "custom.yaml": '"light.*": {}',
      "rules.yaml": "- !include one.yaml",
      "one.yaml": "actions: []",
      "helpers.yaml": "mode: {}",
    },
  );
  for (const [path, domain] of [
    ["themes/blue.yaml", "themes"],
    ["custom.yaml", "customize"],
    ["rules.yaml", "automation"],
    ["one.yaml", "automation"],
    ["helpers.yaml", "input_select"],
  ])
    assert.deepEqual(await reloadDomains(data, path, 0), [domain], path);
});

test("do not guess on ambiguous, unlinked, indirect or invalid YAML", async () => {
  const { data } = await setup(
    "automation: !include shared.yaml\nscript: !include shared.yaml",
    { "shared.yaml": "[]", "scripts.yaml": "night: {}" },
  );
  for (const path of [
    "shared.yaml",
    "scripts.yaml",
    "secrets.yaml",
    "blueprints/script/local/test.yaml",
  ])
    assert.deepEqual(await reloadDomains(data, path, 0), [], path);
  for (const text of [
    "automation: [",
    "script: {}\nscript: {}",
    "script: &shared {}",
    "script: *shared",
    "<<: *base\nscript: {}",
    "!secret name",
    "bad.key: {}",
  ])
    assert.deepEqual(
      await reloadDomains(data, configuration, 0, text),
      [],
      text,
    );
  assert.deepEqual(await reloadDomains(data, configuration, -1), []);
  assert.deepEqual(
    await reloadDomains({ ...data, limited: true }, configuration, 0),
    [],
  );
});

test("do not use a parent offset after an include has changed or become unreadable", async () => {
  const { data } = await setup("zone: !include zones.yaml", {
    "zones.yaml": "- name: Office",
  });
  assert.deepEqual(await reloadDomains(data, "zones.yaml", 0), ["zone"]);
  for (const readSource of [
    async () => "mqtt: !include other.yaml",
    async () => {
      throw new Error("gone");
    },
  ]) {
    assert.deepEqual(
      await reloadDomains({ ...data, readSource }, "zones.yaml", 0),
      [],
    );
  }
});
