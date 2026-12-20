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
