import assert from "node:assert/strict";
import test from "node:test";
import {
  configuration,
  project,
} from "../../../src/editor/configuration/project.ts";
import {
  changedParts,
  isMacroFile,
  readsFile,
  savedParts,
  yamlError,
} from "../../../src/editor/operations/saved-parts.ts";

async function setup(files: Record<string, string>) {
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
        names.set(name, !!child || !!names.get(name));
      }
      return [...names].map(([name, directory]) => ({ name, directory }));
    },
  });
  return {
    data,
    // What has to be read again after this file changes into the new text.
    async change(path: string, after: string) {
      const before = await savedParts(data, path, files[path]);
      return [
        ...changedParts(before, await savedParts(data, path, after)),
      ].sort();
    },
  };
}

const root = `homeassistant:
  name: House
  auth_providers:
    - type: homeassistant
  packages: !include_dir_named packages
automation: !include automations.yaml
script: {}
sensor:
  - platform: template
    sensors: {}
  - platform: hue
frontend:
  themes: !include_dir_merge_named themes
  extra_module_url: []
lovelace:
  mode: yaml
`;

test("only the part that changed says what to reload", async () => {
  const { change } = await setup({ [configuration]: root });
  const edit = (from: string, to: string) =>
    change(configuration, root.replace(from, to));

  assert.deepEqual(await edit("script: {}", "script: {hall: {}}"), [
    "script.reload",
  ]);
  assert.deepEqual(await edit("name: House", "name: Home"), [
    "homeassistant.reload_core_config",
  ]);
  assert.deepEqual(await edit("- type: homeassistant", "- type: command"), [
    "restart",
  ]);
  assert.deepEqual(await edit("sensors: {}", "sensors: {hall: {}}"), [
    "template.reload",
  ]);
  assert.deepEqual(await edit("extra_module_url: []", "x: 1"), ["restart"]);
  assert.deepEqual(await edit("mode: yaml", "mode: storage"), ["unknown"]);
  assert.deepEqual(await edit("script: {}\n", ""), ["script.reload"]);
});

test("comments and spacing are nothing to reload", async () => {
  const { change } = await setup({ [configuration]: root });
  assert.deepEqual(
    await change(configuration, "# mine\n" + root.replace("{}", "{ }")),
    [],
  );
});

test("a package can need more than one reload", async () => {
  const path = "packages/hall.yaml";
  const { change } = await setup({
    [configuration]: root,
    "automations.yaml": "[]",
    [path]: "automation: []\nscript: {}\n",
  });
  assert.deepEqual(
    await change(path, "automation: [{alias: Hall}]\nscript: {hall: {}}\n"),
    ["automation.reload", "script.reload"],
  );
  assert.deepEqual(await change(path, "automation: []\nscript: {hall: {}}\n"), [
    "script.reload",
  ]);
});

test("an included file has the reload of what includes it", async () => {
  const { change } = await setup({
    [configuration]: root,
    "automations.yaml": "[]",
    "themes/night.yaml": "Night: {}",
  });
  assert.deepEqual(await change("automations.yaml", "[{alias: Hall}]"), [
    "automation.reload",
  ]);
  assert.deepEqual(
    await change("themes/night.yaml", "Night: {primary-color: red}"),
    ["frontend.reload_themes"],
  );
});

test("a dashboard and a file that nobody includes need nothing", async () => {
  const { data, change } = await setup({
    [configuration]: `lovelace:
  dashboards:
    lovelace-hall:
      mode: yaml
      title: Hall
      filename: hall.yaml
`,
    "hall.yaml": "views: []",
    "old.yaml": "automation: []",
  });
  assert.deepEqual(await change("hall.yaml", "views: [{title: Hall}]"), []);
  assert.deepEqual(await change("old.yaml", "automation: [{}]"), []);
  assert.equal(readsFile(data, "hall.yaml"), false);
  assert.equal(readsFile(data, "old.yaml"), false);
  assert.equal(readsFile(data, configuration), true);
});

test("a blueprint only counts when something uses it", async () => {
  const path = "blueprints/automation/me/motion.yaml";
  const blueprint = "blueprint: {name: Motion, domain: automation}\n";
  const used = await setup({
    [configuration]: "automation: !include automations.yaml",
    "automations.yaml": "- use_blueprint: {path: me/motion.yaml}",
    [path]: blueprint,
  });
  const unused = await setup({
    [configuration]: "automation: []",
    [path]: blueprint,
  });
  assert.deepEqual(await used.change(path, blueprint + "mode: single"), [
    "automation.reload",
  ]);
  assert.deepEqual(await unused.change(path, blueprint + "mode: single"), []);
});

test("a secret only counts when something uses it", async () => {
  const { change } = await setup({
    [configuration]: "mqtt: {password: !secret mqtt}",
    "secrets.yaml": "mqtt: one\nother: two\n",
  });
  assert.deepEqual(await change("secrets.yaml", "mqtt: new\nother: two\n"), [
    "unknown",
  ]);
  assert.deepEqual(await change("secrets.yaml", "mqtt: one\nother: new\n"), []);
});

test("an anchor hides what is in a part, so nobody can tell", async () => {
  const text = "script: &all {}\nautomation: []\n";
  const { change } = await setup({ [configuration]: text });
  assert.deepEqual(await change(configuration, text.replace("{}", "{a: {}}")), [
    "unknown",
  ]);
});

test("an error points at where the YAML goes wrong", () => {
  assert.equal(yamlError("automation: !include automations.yaml\n"), undefined);
  assert.equal(yamlError("a: 1\na: 2\n"), undefined);
  assert.ok(yamlError("script:\n  hall: [\n")! > 0);
});

test("macros are only the templates in their own folder", () => {
  assert.equal(isMacroFile("custom_templates/tools.jinja"), true);
  assert.equal(isMacroFile("custom_templates/hall/tools.jinja"), true);
  assert.equal(isMacroFile("templates/tools.jinja"), false);
  assert.equal(isMacroFile("custom_templates/readme.md"), false);
});
