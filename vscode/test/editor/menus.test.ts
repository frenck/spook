import assert from "node:assert/strict";
import test from "node:test";
import manifest from "../../package.json" with { type: "json" };

const { menus } = manifest.contributes;

test("view actions keep their title conditions in the visible view's command palette", () => {
  for (const name of [
    "refreshEntities",
    "refreshIcons",
    "refreshAutomationRuns",
    "refreshDiagnostics",
    "refreshOutline",
    "pinOutline",
    "unpinOutline",
    "clearActionFilter",
    "refreshActions",
    "refreshLocalChanges",
  ]) {
    const command = "spook." + name;
    const title = menus["view/title"].find((item) => item.command === command);
    assert.ok(title, command);
    const palette = menus.commandPalette.filter(
      (item) => item.command === command,
    );
    assert.deepEqual(
      palette.map((item) => item.when),
      [title.when.replace(/^view == (spook[.]\w+)/, "view.$1.visible")],
      command,
    );
  }
});

test("local draft inline actions also appear in the same rows' context menus", () => {
  for (const command of [
    "spook.compareLocalDraft",
    "spook.resolveLocalDraft",
  ]) {
    const items = menus["view/item/context"].filter(
      (item) => item.command === command,
    );
    const inline = items.find((item) => item.group.startsWith("inline"));
    assert.ok(inline, command);
    const menu = items.filter((item) => !item.group.startsWith("inline"));
    assert.deepEqual(
      menu.map((item) => item.when),
      [inline.when],
      command,
    );
  }
});

test("automatic check settings stay off by default and application scoped", () => {
  const { properties } = manifest.contributes.configuration;
  for (const name of [
    "spook.validation.checkOnEdit",
    "spook.templates.checkOnEdit",
  ] as const) {
    const setting = properties[name];
    assert.ok(setting, name);
    assert.equal(setting.default, false, name);
    assert.equal(setting.scope, "application", name);
  }
});

test("Home Assistant checks say so in their titles", () => {
  for (const command of [
    "spook.validateDraft",
    "spook.validateOpen",
    "spook.checkTemplates",
  ]) {
    const entry = manifest.contributes.commands.find(
      (item) => item.command === command,
    );
    assert.ok(entry, command);
    assert.ok(entry.title.includes("in Home Assistant"), command);
  }
});
