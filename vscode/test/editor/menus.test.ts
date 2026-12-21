import assert from "node:assert/strict";
import test from "node:test";
import manifest from "../../package.json" with { type: "json" };

import messages from "../../package.nls.json" with { type: "json" };

function english(value: string) {
  return messages[value.slice(1, -1) as keyof typeof messages];
}

const { menus } = manifest.contributes;

test("view actions keep their title conditions in the visible view's command palette", () => {
  for (const name of [
    "refreshEntities",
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

test("Icons has a full editor command and both surfaces can refresh", () => {
  const button = menus["view/title"].find(
    (item) => item.command === "spook.openIconBrowser",
  );
  assert.equal(button?.when, "view == spook.icons && spook.connected");
  assert.match(button?.group ?? "", /^navigation/);
  assert.equal(
    menus.commandPalette.find(
      (item) => item.command === "spook.openIconBrowser",
    )?.when,
    "spook.connected",
  );
  const refresh = "spook.refreshIcons";
  assert.equal(
    menus["view/title"].find((item) => item.command === refresh)?.when,
    button?.when,
  );
  assert.equal(
    menus["editor/title"].find((item) => item.command === refresh)?.when,
    "activeWebviewPanelId == spook.iconBrowser && spook.connected",
  );
  assert.equal(
    menus.commandPalette.find((item) => item.command === refresh)?.when,
    "(view.spook.icons.visible || activeWebviewPanelId == spook.iconBrowser) && spook.connected",
  );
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

test("each host has a keyboard route to every supported command", () => {
  const { commands, keybindings, views } = manifest.contributes;
  const ids = new Set(
    Object.values(views)
      .flat()
      .map(({ id }) => id),
  );
  const desktopOnly = new Set([
    "spook.manageHomes",
    "spook.openWorkspace",
    "spook.openHomeTerminal",
    "spook.openHomeTab",
  ]);
  for (const web of [false, true]) {
    const available = (when: string) =>
      when !== "false" && !(web && when.includes("!isWeb"));
    const reachable = new Set(
      keybindings
        .filter(({ key, when }) => key.trim() && available(when))
        .map(({ command }) => command),
    );
    for (const [menu, items] of Object.entries(menus)) {
      // The remote picker is also reachable via the Open a Remote Window command.
      if (!menu.endsWith("/context") && menu !== "statusBar/remoteIndicator")
        continue;
      for (const item of items) {
        if (!available(item.when)) continue;
        if ("group" in item && item.group?.startsWith("inline")) continue;
        if (menu === "view/item/context") {
          // A route via Shift+F10 also needs a focusable contributed view.
          const view = /\bview == ([\w.]+)/.exec(item.when)?.[1];
          assert.ok(view && ids.has(view), item.command);
        }
        reachable.add(item.command);
      }
    }
    for (const { command, title } of commands) {
      if (web && desktopOnly.has(command)) continue;
      assert.ok(title.trim(), command);
      const entries = menus.commandPalette.filter(
        (item) => item.command === command,
      );
      // VS Code contributes commands to the palette unless a menu rule restricts them.
      if (entries.length && !entries.some(({ when }) => available(when)))
        assert.ok(reachable.has(command), command);
    }
  }
});

test("fresh installs show the home and run application-scoped checks by default", () => {
  const { properties } = manifest.contributes.configuration;
  for (const name of [
    "spook.validation.checkOnEdit",
    "spook.templates.checkOnEdit",
    "spook.sidebar.alwaysShow",
    "spook.browser.openOnConnect",
  ] as const) {
    const setting = properties[name];
    assert.ok(setting, name);
    assert.equal(setting.default, true, name);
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
    assert.ok(english(entry.title).includes("in Home Assistant"), command);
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
  assert.equal(english(entry.title), "Review Previous Revision");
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
  expectPalette(
    "spook.openWorkspace",
    "!isWeb && (!spook.configurationWorkspace || spook.workspaceNameChanged)",
    "!isWeb",
  );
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
  expectPalette("spook.showExplorer", "spook.connected");
  expectPalette("spook.disconnect", "spook.connected || spook.reconnecting");
});

test("Home Assistant owns editing and Spook owns diagnostics, leaving Explorer for files", () => {
  const { views, viewsContainers } = manifest.contributes;
  assert.deepEqual(
    viewsContainers.activitybar.map((item) => item.title),
    ["Home Assistant", "Spook"],
  );
  assert.ok(!("explorer" in views));
  assert.deepEqual(
    views.spookHomeAssistant.map((view) => english(view.name)),
    ["Home", "Devices and Entities", "In This Document", "Local Drafts"],
  );
  assert.deepEqual(
    views.spook.map((view) => english(view.name)),
    ["Repairs and Logs", "Automation Runs", "Watch", "Catalog", "Icons"],
  );
  for (const group of Object.values(views)) {
    for (const [index, view] of group.entries())
      assert.equal(
        view.visibility,
        index === 0 || view.id === "spook.entities" ? "visible" : "collapsed",
      );
  }
  for (const name of [
    "showExplorer",
    "groupHomeFiles",
    "filterExplorer",
    "refreshExplorer",
  ])
    expectPalette("spook." + name, "spook.connected");
  assert.doesNotMatch(JSON.stringify(menus), /spook\.homeMirror/);
});

test("the disconnected Home Assistant sidebar exposes Connect on first open", () => {
  const { views, viewsWelcome } = manifest.contributes;
  const panel = views.spookHomeAssistant.find(
    (view) =>
      view.visibility === "visible" &&
      view.when.includes("config.spook.sidebar.alwaysShow"),
  );
  assert.ok(panel);
  assert.ok(
    viewsWelcome.some(
      (item) =>
        item.view === panel.id &&
        item.when.includes("!spook.connected") &&
        english(item.contents).includes("(command:spook.connect)"),
    ),
  );
});

test("Run and Debug can guide linked flows and new drafts while breakpoints stay on saved documents", () => {
  const adapter = manifest.contributes.debuggers.find(
    (item) => item.type === "spook",
  )!;
  assert.deepEqual(adapter.languages, ["spook-yaml", "yaml"]);
  assert.match(adapter.when, /spook\.debugDocument/);
  assert.match(adapter.when, /spook\.newDebugDraft/);
  assert.match(adapter.when, /spook\.linkedFlows/);
  expectPalette("spook.attachDebugger", "spook.connected && " + adapter.when);
  for (const rule of manifest.contributes.breakpoints)
    assert.equal(
      rule.when,
      "config.spook.debug.enabled && spook.debugDocument",
    );
});

test("the home header opens the integrated browser on trusted desktop connections", () => {
  expectPalette(
    "spook.openHomeTab",
    "!isWeb && isWorkspaceTrusted && spook.connected",
  );
  const button = menus["view/title"].find(
    (item) => item.command === "spook.openHomeTab",
  );
  assert.equal(
    button?.when,
    "view == spook.home && !isWeb && isWorkspaceTrusted && spook.connected",
  );
  assert.match(button?.group ?? "", /^navigation/);
});

test("the native remote indicator labels the workspace and offers the connection menu", () => {
  const formatter = manifest.contributes.resourceLabelFormatters.find(
    (entry) => entry.scheme === "spook-config",
  );
  assert.equal(formatter?.formatting.workspaceSuffix, "Home Assistant");
  assert.equal(formatter?.formatting.label, "${path}");
  assert.deepEqual(
    manifest.contributes.commands.find(
      (entry) => entry.command === "spook.remoteHome",
    ),
    { command: "spook.remoteHome", title: "Home Assistant" },
  );
  assert.deepEqual(menus["statusBar/remoteIndicator"], [
    {
      command: "spook.remoteHome",
      when: "spook.configurationWorkspace",
      group: "virtualfs_01_spook-config_connection",
    },
  ]);
});

test("F2 renames only a single focused item in a connected, trusted home tree", () => {
  const keys = manifest.contributes.keybindings.filter(
    (item) => item.key === "f2",
  );
  assert.deepEqual(
    keys.map((item) => item.command),
    [
      "spook.renameExplorerDocument",
      "spook.renameRegistryItem",
      "spook.renameWatchTemplate",
    ],
  );
  for (const [i, view] of ["home", "entities", "watch"].entries())
    assert.equal(
      keys[i].when,
      `focusedView == spook.${view} && listFocus && !inputFocus && !listMultiSelection && isWorkspaceTrusted && spook.connected`,
    );
  const scene = menus["view/item/context"].find(
    (item) => item.command === "spook.renameExplorerDocument",
  );
  assert.match(scene!.when, /sceneDocument/);
});

test("the direct terminal shortcut only applies to dedicated desktop configuration windows", () => {
  const command = "spook.openHomeTerminal";
  const shortcut = manifest.contributes.keybindings.find(
    (item) => item.command === command,
  );
  assert.equal(shortcut?.key, "ctrl+shift+`");
  assert.equal(
    shortcut?.when,
    "!isWeb && isWorkspaceTrusted && virtualWorkspace == spook-config && workspaceFolderCount == 1",
  );
  assert.match(
    menus["view/title"].find((item) => item.command === command)?.when ?? "",
    /view == spook.home/,
  );
});
