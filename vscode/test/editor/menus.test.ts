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

test("every inline tree action has a matching keyboard context menu entry", () => {
  const items = menus["view/item/context"];
  for (const inline of items.filter((item) =>
    item.group.startsWith("inline"),
  )) {
    assert.ok(
      items.some(
        (item) =>
          item.command === inline.command &&
          item.when === inline.when &&
          !item.group.startsWith("inline"),
      ),
      inline.command,
    );
  }
});

test("commands hidden from the palette keep a keyboard route", () => {
  const { commands, keybindings } = manifest.contributes;
  const reachable = new Set(
    keybindings
      .filter(({ key, when }) => key.trim() && when !== "false")
      .map(({ command }) => command),
  );
  for (const [menu, items] of Object.entries(menus)) {
    if (!menu.endsWith("/context")) continue;
    for (const item of items) {
      if (item.when === "false") continue;
      if ("group" in item && item.group?.startsWith("inline")) continue;
      reachable.add(item.command);
    }
  }
  for (const { command } of commands) {
    const hidden = menus.commandPalette.some(
      (item) => item.command === command && item.when === "false",
    );
    if (hidden) assert.ok(reachable.has(command), command);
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

test("keeping the previous revision stays off by default and application scoped", () => {
  const { properties } = manifest.contributes.configuration;
  const setting = properties["spook.drafts.keepPreviousRevision"];
  assert.ok(setting, "spook.drafts.keepPreviousRevision");
  assert.equal(setting.default, false);
  assert.equal(setting.scope, "application");
});

test("restore previous revision is titled for review", () => {
  const entry = manifest.contributes.commands.find(
    (item) => item.command === "spook.restorePrevious",
  );
  assert.ok(entry, "spook.restorePrevious");
  assert.equal(entry.title, "Review Previous Revision");
});

test("restore previous revision is only offered in the palette for spook documents", () => {
  const palette = menus.commandPalette.filter(
    (item) => item.command === "spook.restorePrevious",
  );
  assert.equal(palette.length, 1);
  assert.ok(
    palette[0].when.includes("resourceScheme == spook"),
    palette[0].when,
  );
});

function expectPalette(command: string, when: string, enablement?: string) {
  const entry = manifest.contributes.commands.find(
    (item) => item.command === command,
  );
  assert.ok(entry, command);
  assert.equal(
    "enablement" in entry ? entry.enablement : undefined,
    enablement,
    command,
  );
  assert.deepEqual(
    menus.commandPalette
      .filter((item) => item.command === command)
      .map((item) => item.when),
    [when],
    command,
  );
}

test("desktop home commands stay available offline and hidden on the web", () => {
  expectPalette("spook.manageHomes", "!isWeb");
  expectPalette("spook.openWorkspace", "!isWeb && !spook.workspace", "!isWeb");
});

test("trusted folders retain formatting and link management without a connection", () => {
  expectPalette(
    "spook.formatConfiguration",
    "isWorkspaceTrusted && !editorReadonly && (resourceScheme == spook || spook.configurationFile)",
  );
  for (const command of [
    "spook.resumeConfiguration",
    "spook.unlinkConfiguration",
  ])
    expectPalette(
      command,
      "isWorkspaceTrusted && workspaceFolderCount > 0 && !spook.workspace",
    );
});

test("disconnected homes hide remote checks and Explorer actions", () => {
  expectPalette("spook.validateOpen", "spook.connected");
  expectPalette("spook.showExplorer", "spook.connected && !spook.workspace");
  expectPalette("spook.disconnect", "spook.connected || spook.reconnecting");
});
