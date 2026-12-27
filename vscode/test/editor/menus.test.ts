import assert from "node:assert/strict";
import test from "node:test";

import manifest from "../../package.json" with { type: "json" };
import messages from "../../package.nls.json" with { type: "json" };
import { settings } from "../settings.ts";
import { applies, type Context } from "./when.ts";

function english(value: string) {
  return messages[value.slice(1, -1) as keyof typeof messages];
}

const { menus } = manifest.contributes;

test("view actions keep their title conditions in the visible view's command palette", () => {
  for (const name of [
    "refreshEntities",
    "refreshRecentRuns",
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

// Refactor and Quick Fix offer these. The tests of the three providers show it.
const codeActions = [
  "spook.duplicateDashboardCard",
  "spook.moveDashboardCardUp",
  "spook.moveDashboardCardDown",
  "spook.moveDashboardCardTo",
  "spook.copyDashboardCardTo",
  "spook.editBlueprintInput",
  "spook.decodeTemplate",
];

test("code actions stay out of the palette", () => {
  for (const command of codeActions) expectPalette(command, "false");
});

test("menus have short names, the palette the ones people search for", () => {
  const { commands } = manifest.contributes;
  const titleOf = (id: string) =>
    english(commands.find(({ command }) => command === id)!.title);
  const pairs = [
    ["spook.entityReferences", "spook.whereUsed", "Where Used…"],
    ["spook.entityRuns", "spook.showEntityRuns", "Show Runs…"],
  ];
  const contexts = [...menus["editor/context"], ...menus["view/item/context"]];
  for (const [long, short, title] of pairs) {
    assert.equal(titleOf(short), title);
    expectPalette(short, "false");
    expectPalette(long, "spook.connected");
    assert.equal(
      contexts.filter(({ command }) => command === short).length,
      3,
      "the editor, Entities and Watch",
    );
  }

  // Show Runs… would read as the runs of the automation in that row. These are
  // the runs that used it as an entity, so the long name stays there.
  const runs = (viewItem: string, view: string) =>
    menus["view/item/context"]
      .filter(
        ({ command, when }) =>
          /ntityRuns$/.test(command) &&
          applies(when, {
            view,
            viewItem,
            "spook.canFindEntityRuns": true,
          }),
      )
      .map(({ command }) => command);
  for (const [view, row] of [
    ["spook.entities", "spook.entity"],
    ["spook.entities", "spook.watched"],
    ["spook.watch", "spook.watchPin"],
  ]) {
    assert.deepEqual(runs(row, view), ["spook.showEntityRuns"]);
    assert.deepEqual(runs(row + ".yaml", view), ["spook.showEntityRuns"]);
    assert.deepEqual(runs(row + ".managed", view), ["spook.entityRuns"]);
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
    "spook.openHomeTerminal",
    "spook.openHomeTab",
  ]);
  for (const web of [false, true]) {
    const available = (when: string) =>
      when !== "false" && !(web && when.includes("!isWeb"));
    const reachable = new Set([
      ...codeActions,
      ...keybindings
        .filter(({ key, when }) => key.trim() && available(when))
        .map(({ command }) => command),
    ]);
    for (const [menu, items] of Object.entries(menus)) {
      // The remote picker is also reachable via the Open a Remote Window command,
      // and the title of a comment with Shift+Alt+F9 and Shift+Tab.
      if (
        !menu.endsWith("/context") &&
        menu !== "statusBar/remoteIndicator" &&
        menu !== "comments/commentThread/title"
      )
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
  for (const name of [
    "spook.checks.askHome",
    "spook.checks.namesAndFields",
    "spook.sidebar.alwaysShow",
    "spook.browser.openOnConnect",
    "spook.configurationFolder.hideSystemFiles",
  ]) {
    const setting = settings[name];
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

test("undoing a save is on by default and application scoped", () => {
  const setting = settings["spook.drafts.undoSave"];
  assert.equal(setting?.default, true);
  assert.equal(setting.scope, "application");
});

test("a folder from somebody else cannot turn on what leaves the editor", () => {
  // Formatting sends templates, live feedback observes and checking asks.
  for (const [name, value] of [
    ["spook.yaml.format", "all"],
    ["spook.live.feedback", "results"],
    ["spook.checks.askHome", true],
  ] as const) {
    const setting = settings[name];
    assert.equal(setting?.default, value, name);
    assert.equal(setting.scope, "application", name);
  }
});

test("the settings page has chapters, and every setting has its place", () => {
  const chapters = manifest.contributes.configuration;
  assert.deepEqual(
    chapters.map(({ title }) => english(title)),
    [
      "Connection",
      "While you type",
      "Checks",
      "Files",
      "Runs",
      "Drafts",
      "AI",
      "Other",
    ],
  );
  for (const [index, { order, properties }] of chapters.entries()) {
    assert.equal(order, index + 1);
    assert.deepEqual(
      Object.values(properties).map((setting) => setting.order),
      Object.keys(properties).map((_, at) => at + 1),
    );
  }
});

test("hiding the welcome does not hide Repairs and Logs", () => {
  const { spook, spookHomeAssistant } = manifest.contributes.views;
  const when = (views: typeof spook, id: string) =>
    views.find((view) => view.id === id)?.when;
  const diagnostics = when(spook, "spook.diagnostics");
  assert.ok(diagnostics);
  assert.doesNotMatch(diagnostics, /showWelcome/);
  // Both sidebars show and hide together.
  assert.equal(diagnostics, when(spookHomeAssistant, "spook.entities"));
});

test("the way back from a save is named after what it does", () => {
  const entry = manifest.contributes.commands.find(
    (item) => item.command === "spook.restorePrevious",
  );
  assert.ok(entry, "spook.restorePrevious");
  assert.equal(english(entry.title), "Undo Last Save…");
});

test("the previous revision is only offered when there is one", () => {
  const saved = draft("/Home/automations/hall.yaml");
  const back = { ...saved, "spook.previousRevision": true };
  for (const menu of ["commandPalette", "editor/title"] as const) {
    assert.ok(offers(menu, "restorePrevious", back), menu);
    assert.ok(!offers(menu, "restorePrevious", saved), menu);
  }
});

test("earlier versions are in the menus, but never on the toolbar", () => {
  const saved = draft("/Home/automations/hall.yaml");
  assert.ok(offers("editor/title", "earlierVersions", saved));
  assert.ok(offers("commandPalette", "earlierVersions", saved));
  assert.ok(!toolbar(saved).includes("earlierVersions"));

  const fresh = { ...saved, "spook.newDraft": true };
  assert.ok(!offers("editor/title", "earlierVersions", fresh));
  // A deleted item has no editor, so the palette has it with any home.
  assert.ok(
    offers("commandPalette", "earlierVersions", { "spook.hasHome": true }),
  );

  const sidebar = menus["view/item/context"].filter(
    (item) => item.command === "spook.earlierVersions",
  );
  assert.equal(sidebar.length, 1);
  assert.doesNotMatch(sidebar[0].group, /^inline/);
  // The list also works without a connection.
  assert.doesNotMatch(sidebar[0].when, /connected/);
});

test("the way back to Home Assistant is in the menus, for what is there to edit", () => {
  const command = "openInHomeAssistant";
  for (const kind of ["automations", "scripts"]) {
    // Also without a connection: the address does not need one.
    const saved = draft(`/Home/${kind}/hall.yaml`);
    assert.ok(offers("editor/title", command, saved), kind);
    assert.ok(offers("commandPalette", command, saved), kind);
    assert.ok(!toolbar(saved).includes(command), kind);

    const fresh = { ...saved, "spook.newDraft": true };
    assert.ok(!offers("editor/title", command, fresh), kind);
    assert.ok(!offers("commandPalette", command, fresh), kind);
  }
  for (const other of [
    draft("/Home/dashboards/hall.yaml"),
    draft("/Home/scenes/hall.yaml"),
    { "spook.hasHome": true },
  ]) {
    assert.ok(!offers("editor/title", command, other));
    assert.ok(!offers("commandPalette", command, other));
  }

  const row = (viewItem: string) =>
    offers("view/item/context", command, { view: "spook.home", viewItem });
  assert.ok(row("spook.document"));
  assert.ok(row("spook.document.pinned.off"));
  assert.ok(!row("spook.dashboardDocument"));
  assert.ok(!row("spook.sceneDocument"));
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

test("one command serves a draft and the file on disk it belongs to", () => {
  const dashboard =
    "(isWorkspaceTrusted && spook.fileDashboard && spook.linkedEditor) || (!spook.newDraft && (resourceScheme == spook && resourcePath =~ /\\/dashboards\\/[^\\/]+[.]yaml$/))";
  for (const command of [
    "spook.viewDashboard",
    "spook.openDashboardExternal",
    "spook.copyDashboardLink",
  ])
    expectPalette(command, dashboard);
  expectPalette(
    "spook.validateDraft",
    "spook.connected && ((isWorkspaceTrusted && spook.linkedFlows) || resourceScheme == spook)",
  );
});

test("Compare with Saved is offered offline", () => {
  expectPalette(
    "spook.compareDocument",
    "!spook.newDraft && (resourceScheme == spook)",
  );
});

test("the homes of this computer stay available offline and hidden on the web", () => {
  expectPalette("spook.manageHomes", "!isWeb");
});

test("the configuration folder is offered everywhere but where it is a folder already", () => {
  expectPalette(
    "spook.openConfigurationFolder",
    "isWorkspaceTrusted && !spook.folderIsLocal",
  );
  const [offer] = menus["view/title"].filter(
    ({ command }) => command === "spook.openConfigurationFolder",
  );
  assert.equal(
    offer.when,
    "view == spook.home && isWorkspaceTrusted && !spook.folderIsLocal",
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
  expectPalette("spook.filterExplorer", "spook.connected");
  expectPalette("spook.disconnect", "spook.hasHome || spook.reconnecting");
  expectPalette("spook.tryAgain", "spook.notAnswering");
});

test("Home Assistant owns editing and Spook owns diagnostics, leaving Explorer for files", () => {
  const { views, viewsContainers } = manifest.contributes;
  assert.deepEqual(
    viewsContainers.activitybar.map((item) => item.title),
    ["Home Assistant", "Spook"],
  );
  // Only there while the files of a configuration folder are not.
  assert.deepEqual(
    views.explorer.map(({ id, when }) => [id, when]),
    [["spook.configurationFolderNotice", "spook.configurationFolderWaitsFor"]],
  );
  assert.deepEqual(
    views.spookHomeAssistant.map((view) => english(view.name)),
    ["Home", "Devices and Entities", "In This Document", "Local Drafts"],
  );
  assert.deepEqual(
    views.spook.map((view) => english(view.name)),
    ["Repairs and Logs", "Recent Runs", "Watch", "Catalog", "Icons"],
  );
  for (const group of Object.values(views)) {
    for (const [index, view] of group.entries())
      assert.equal(
        view.visibility,
        index === 0 || view.id === "spook.entities" ? "visible" : "collapsed",
      );
  }
  for (const name of ["groupHomeFiles", "filterExplorer", "refreshExplorer"])
    expectPalette("spook." + name, "spook.connected");
  assert.doesNotMatch(JSON.stringify(menus), /spook\.homeMirror/);
});

test("the views stay while the home is away, and only a goodbye takes them away", () => {
  const { views, viewsWelcome } = manifest.contributes;
  const all = [...views.spookHomeAssistant, ...views.spook];
  assert.deepEqual(
    all.filter((view) => view.when === "spook.hasHome").map(({ id }) => id),
    [
      "spook.home",
      "spook.documentOutline",
      "spook.recentRuns",
      "spook.watch",
      "spook.actions",
      "spook.icons",
    ],
  );
  assert.ok(all.every((view) => !view.when.includes("spook.connected")));

  const again = viewsWelcome.find(
    (item) => item.when === "spook.notAnswering",
  )!;
  assert.match(english(again.contents), /command:spook\.tryAgain/);
  assert.match(english(again.contents), /command:spook\.disconnect/);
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
        item.when.includes("!spook.hasHome") &&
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

test("the remote indicator shows the name of the home, and its menu always has Home Assistant", () => {
  const formatter = manifest.contributes.resourceLabelFormatters.find(
    (entry) => entry.scheme === "spook-config",
  );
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
      when: "!spook.folderIsLocal",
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

test("the usual key opens a terminal on the home as the first one of its window", () => {
  const usual = manifest.contributes.keybindings.find(
    (item) => item.key === "ctrl+`",
  );
  assert.equal(usual?.command, "spook.openHomeTerminal");

  const home = {
    isWorkspaceTrusted: true,
    virtualWorkspace: "spook-config",
    workspaceFolderCount: 1,
  };
  // Also while the home is still coming back: the terminal waits for it.
  assert.ok(applies(usual.when, home));
  // After that, the key of VS Code shows and hides the panel like it always did.
  for (const other of [
    { terminalCount: 1 },
    { virtualWorkspace: "" },
    { workspaceFolderCount: 2 },
    { "spook.noHomeTerminal": true },
    { isWorkspaceTrusted: false },
    { isWeb: true },
  ])
    assert.ok(!applies(usual.when, { ...home, ...other }));
});

type Menu = keyof typeof menus;

function draft(path: string, more: Context = {}): Context {
  return {
    resourceScheme: "spook",
    resource: "spook://draft" + path,
    resourcePath: path,
    isWorkspaceTrusted: true,
    "spook.connected": true,
    ...more,
  };
}

function shown(menu: Menu, context: Context) {
  return menus[menu]
    .filter((item) => applies(item.when, context))
    .map((item) => ({
      command: item.command.replace("spook.", ""),
      group: "group" in item ? String(item.group) : "",
    }));
}

function offers(menu: Menu, command: string, context: Context) {
  return shown(menu, context).some((item) => item.command === command);
}

// The icons beside the tabs, from left to right.
function toolbar(context: Context) {
  const position = (group: string) => Number(group.split("@")[1] ?? 0);
  return shown("editor/title", context)
    .filter((item) => item.group.startsWith("navigation"))
    .sort((a, b) => position(a.group) - position(b.group))
    .map((item) => item.command);
}

test("the toolbar of a draft holds only what people reach for all day", () => {
  for (const kind of ["automations", "scripts"])
    assert.deepEqual(toolbar(draft(`/Home/${kind}/hall.yaml`)), [
      "runHistory",
      "compareDocument",
      "saveDocument",
    ]);
  assert.deepEqual(toolbar(draft("/Home/dashboards/hall.yaml")), [
    "previewDashboard",
    "compareDocument",
    "saveDocument",
  ]);
});

test("a review of both changes has one button, in words, next to the difference", () => {
  const review = { resourceScheme: "spook-merge" };
  assert.deepEqual(toolbar(review), ["saveMerge"]);
  const command = manifest.contributes.commands.find(
    (item) => item.command === "spook.saveMerge",
  )!;
  // VS Code shows the title of a button that has no icon.
  assert.ok(!("icon" in command));
  assert.equal(english(command.title), "Save Both Changes");
  assert.ok(offers("editor/title", "applyMerge", review));
  for (const name of ["saveMerge", "applyMerge"])
    assert.ok(offers("commandPalette", name, review), name);
});

test("what left the toolbar is still in its menu, the right-click menu or the palette", () => {
  const dashboard = draft("/Home/dashboards/hall.yaml");
  assert.ok(offers("editor/title", "inspect", dashboard));
  for (const command of ["openDashboardExternal", "copyDashboardLink"]) {
    assert.ok(!offers("editor/title", command, dashboard), command);
    assert.ok(offers("commandPalette", command, dashboard), command);
  }
  for (const command of ["askCopilot", "validateDraft"]) {
    assert.ok(!offers("editor/title", command, dashboard), command);
    assert.ok(offers("editor/context", command, dashboard), command);
    assert.ok(offers("commandPalette", command, dashboard), command);
  }
});

test("a recorded run keeps both comparisons in the menu of its toolbar", () => {
  const run = { resourceScheme: "spook-trace", resource: "spook-trace://run" };
  assert.deepEqual(toolbar(run), [
    "previousTraceStep",
    "traceSteps",
    "nextTraceStep",
    "openTraceStep",
  ]);
  for (const command of ["compareTrace", "compareRuns"])
    assert.ok(offers("editor/title", command, run), command);
  for (const command of ["previousRunIssue", "nextRunIssue"]) {
    assert.ok(offers("editor/title", command, run), command);
    assert.ok(!offers("editor/context", command, run), command);
  }
});

test("an error in a log has a menu, for as far as somebody knows whose log it is", () => {
  const shown = (context: Record<string, unknown>) =>
    ["fixLogEntry", "reportLogEntry", "copyLogEntry"].filter((command) =>
      offers("editor/context", command, {
        isWorkspaceTrusted: true,
        "spook.connected": true,
        "spook.homeAssistantLogs": ["spook-log://a/Log.log"],
        ...context,
      }),
    );
  const tab = { resourceScheme: "spook-log", resourceFilename: "Log.log" };
  const own = { ...tab, resource: "spook-log://a/Log.log" };
  assert.deepEqual(shown(own), ["fixLogEntry", "reportLogEntry"]);
  assert.deepEqual(shown({ ...tab, resource: "spook-log://app/Log.log" }), []);
  assert.deepEqual(shown({ ...own, isWorkspaceTrusted: false }), []);
  assert.deepEqual(shown({ ...own, "config.chat.disableAIFeatures": true }), [
    "reportLogEntry",
  ]);

  const file = (scheme: string, name: string, folder = "/House") => ({
    resourceScheme: scheme,
    resource: `${scheme}:${folder}/${name}`,
    resourceFilename: name,
    resourcePath: `${folder}/${name}`,
  });
  const log = "home-assistant.log";
  assert.deepEqual(shown(file("spook-config", log)), [
    "fixLogEntry",
    "reportLogEntry",
  ]);
  for (const older of [
    file("spook-config", log + ".1"),
    file("spook-config", log, "/House/backup"),
    file("file", log),
    file("file", log + ".old"),
    file("file", "home-assistant-monday.log"),
  ])
    assert.deepEqual(shown(older), ["fixLogEntry", "copyLogEntry"]);
  assert.deepEqual(shown(file("file", "configuration.yaml")), []);
  assert.deepEqual(shown(file("file", "other.log")), []);
});

test("the practice hallway offers its live checks, and nothing for Copilot", () => {
  const practice = {
    resourceScheme: "spook-practice",
    "spook.practice": true,
  };
  assert.ok(offers("commandPalette", "showLiveChecks", practice));

  // A practice run opens in the same view as a recorded one.
  const run = { resourceScheme: "spook-trace", isWorkspaceTrusted: true };
  for (const menu of ["commandPalette", "editor/context"] as const) {
    assert.ok(offers(menu, "askCopilot", run), menu);
    assert.ok(
      !offers(menu, "askCopilot", { ...run, "spook.practice": true }),
      menu,
    );
  }
});

test("right-click in the text is about the text, not about managing the document", () => {
  const document = draft("/Home/automations/hall.yaml", {
    "spook.canCategorize": true,
    "spook.canLabel": true,
    "spook.canChangeIcon": true,
  });
  for (const command of [
    "renameDocument",
    "deleteDocument",
    "duplicateDocument",
    "changeCategory",
    "changeLabels",
    "changeIcon",
  ]) {
    assert.ok(!offers("editor/context", command, document), command);
    assert.ok(offers("commandPalette", command, document), command);
  }
  assert.ok(offers("editor/context", "findUses", document));
});

test("Devices and Entities leaves the connection to the Home view, and VS Code its own Explorer", () => {
  const entities = shown("view/title", {
    view: "spook.entities",
    isWorkspaceTrusted: true,
    "spook.connected": true,
  }).map((item) => item.command);
  for (const command of [
    "openDocument",
    "showExplorer",
    "openHome",
    "connect",
    "details",
    "disconnect",
  ])
    assert.ok(!entities.includes(command), command);
  assert.ok(entities.includes("findEntity"));
  // VS Code cannot search the files of a home, so Spook's search is there.
  assert.deepEqual(
    menus["explorer/context"].map(({ command, when }) => [command, when]),
    [
      [
        "spook.searchHome",
        "resourceScheme == spook-config && explorerResourceIsFolder && spook.connected",
      ],
    ],
  );
});

test("no menu lists the same entry twice", () => {
  for (const [menu, items] of Object.entries(menus)) {
    const entries = items.map((item) => JSON.stringify(item));
    assert.deepEqual(
      entries.filter((entry, i) => entries.indexOf(entry) !== i),
      [],
      menu,
    );
  }
});

test("Stop Inspecting and a waiting proposal stay on the document they belong to", () => {
  const hall = draft("/Home/automations/hall.yaml", {
    "config.spook.ai.editorTools": true,
  });
  const elsewhere = draft("/Home/automations/attic.yaml", hall);
  elsewhere.resource = "spook://draft/Home/automations/attic.yaml";
  for (const [command, key] of [
    ["stopInspection", "spook.inspecting"],
    ["reviewStagedProposal", "spook.proposalReady"],
  ]) {
    const waiting = { [key]: [hall.resource] };
    assert.ok(toolbar({ ...hall, ...waiting }).includes(command), command);
    assert.ok(
      !offers("editor/title", command, { ...elsewhere, ...waiting }),
      command,
    );
    assert.ok(!offers("editor/title", command, { ...hall, [key]: false }));
  }
});

test("a home called scripts or automations offers runs on no dashboard", () => {
  for (const home of ["scripts", "automations"]) {
    const dashboard = draft(`/${home}/dashboards/hall.yaml`);
    assert.ok(!offers("editor/title", "runHistory", dashboard), home);
    assert.ok(!offers("commandPalette", "runHistory", dashboard), home);
    assert.ok(!offers("commandPalette", "watchDocument", dashboard), home);

    const scene = draft(`/${home}/scenes/movie.yaml`);
    assert.ok(!offers("editor/title", "inspect", scene), home);
    assert.ok(!offers("commandPalette", "inspect", scene), home);
  }
});

test("a linked blueprint offers an explanation, and no check it has to refuse", () => {
  const blueprint = {
    resourceScheme: "file",
    resourcePath: "/config/blueprints/automation/hall.yaml",
    isWorkspaceTrusted: true,
    "spook.connected": true,
    "spook.configurationFile": true,
    "spook.linkedEditor": true,
    "spook.linkedFlows": false,
  };
  assert.deepEqual(toolbar(blueprint), []);
  for (const command of ["startFileChecks", "validateFileSection"])
    assert.ok(!offers("commandPalette", command, blueprint), command);
  for (const menu of ["commandPalette", "editor/context"] as const)
    assert.ok(offers(menu, "explainTarget", blueprint), menu);
});

test("a row offers what changes its automation, and keeps its other actions", () => {
  const offered = (viewItem: string, connected = true) =>
    menus["view/item/context"]
      .filter(({ when }) =>
        applies(when, {
          view: "spook.home",
          viewItem,
          "spook.connected": connected,
          isWorkspaceTrusted: true,
        }),
      )
      .map(({ command }) => command);
  const switches = ["spook.turnOnAutomation", "spook.turnOffAutomation"];
  const others = (viewItem: string) =>
    offered(viewItem).filter((command) => !switches.includes(command));

  for (const pinned of ["", ".pinned"]) {
    const row = "spook.document" + pinned;
    const plain = offered(row);
    assert.ok(plain.length > 4);
    assert.ok(!plain.some((command) => switches.includes(command)));
    assert.deepEqual(others(row + ".on"), plain);
    assert.deepEqual(others(row + ".off"), plain);
    assert.ok(offered(row + ".off").includes("spook.turnOnAutomation"));
    assert.ok(!offered(row + ".off").includes("spook.turnOffAutomation"));
    assert.ok(offered(row + ".on").includes("spook.turnOffAutomation"));
    assert.ok(!offered(row + ".off", false).includes("spook.turnOnAutomation"));
  }
  expectPalette(
    "spook.turnOnAutomation",
    "spook.connected && spook.automationState == off",
  );
});

test("the runs of an automation or script are right below its switch", () => {
  const items = menus["view/item/context"];
  const group = items.filter(({ group }) => group?.startsWith("0_state"));
  assert.deepEqual(
    group.map(({ command, group }) => [command, group]),
    [
      ["spook.turnOnAutomation", "0_state"],
      ["spook.turnOffAutomation", "0_state"],
      ["spook.runNow", "0_state@1"],
      ["spook.showItemRuns", "0_state@2"],
      ["spook.whyNotRun", "0_state@8"],
      ["spook.whyState", "0_state@9"],
    ],
  );
  const [, , , runs] = group;
  for (const [viewItem, offered] of [
    ["spook.document", true],
    ["spook.document.pinned.off", true],
    ["spook.dashboardDocument", false],
    ["spook.sceneDocument", false],
  ] as const)
    assert.equal(
      applies(runs.when, {
        view: "spook.home",
        viewItem,
        "spook.connected": true,
      }),
      offered,
    );

  // The palette has the same command under its long name.
  expectPalette("spook.showItemRuns", "false");
  assert.equal(english("%command.spook.showItemRuns%"), "Show Runs…");
});

test("running something is offered by name, and never on the toolbar", () => {
  const saved = {
    resourceScheme: "spook",
    resourcePath: "/home/automations/hall.yaml",
    "spook.connected": true,
    "spook.canRunNow": true,
    isWorkspaceTrusted: true,
  };
  const row = { ...saved, view: "spook.home", viewItem: "spook.document.off" };
  for (const folder of ["automations", "scripts"])
    for (const menu of ["commandPalette", "editor/context"] as const)
      assert.ok(
        offers(menu, "runNow", {
          ...saved,
          resourcePath: `/home/${folder}/hall.yaml`,
        }),
        menu,
      );
  assert.ok(offers("view/item/context", "runNow", row));
  assert.ok(!toolbar(saved).includes("spook.runNow"));

  for (const without of [
    { "spook.connected": false },
    { "spook.canRunNow": false },
    { isWorkspaceTrusted: false },
  ])
    for (const [menu, context] of [
      ["commandPalette", saved],
      ["editor/context", saved],
      ["view/item/context", row],
    ] as const)
      assert.ok(!offers(menu, "runNow", { ...context, ...without }), menu);

  for (const other of [
    { "spook.newDraft": true },
    { resourcePath: "/home/dashboards/hall.yaml" },
    { resourcePath: "/home/scenes/hall.yaml" },
  ])
    for (const menu of ["commandPalette", "editor/context"] as const)
      assert.ok(!offers(menu, "runNow", { ...saved, ...other }), menu);

  // What is written by hand runs from its own file, linked to this home.
  const file = {
    ...saved,
    resourceScheme: "file",
    resourcePath: "/config/packages/hall.yaml",
    "spook.linkedFlows": true,
  };
  for (const menu of ["commandPalette", "editor/context"] as const) {
    assert.ok(offers(menu, "runNow", file), menu);
    for (const without of [
      { "spook.linkedFlows": false },
      { "spook.connected": false },
      { "spook.canRunNow": false },
      { isWorkspaceTrusted: false },
    ])
      assert.ok(!offers(menu, "runNow", { ...file, ...without }), menu);
  }
  assert.ok(!toolbar(file).includes("spook.runNow"));
  assert.equal(english("%command.spook.runNow%"), "Run Now…");
});

test("why is only asked where the home can answer, and an automation can say why not", () => {
  const offered = (view: string, viewItem: string, context = {}) =>
    menus["view/item/context"]
      .filter(({ when }) =>
        applies(when, {
          view,
          viewItem,
          "spook.connected": true,
          "spook.canAskWhy": true,
          "spook.canAskWhyNot": true,
          ...context,
        }),
      )
      .map(({ command }) => command)
      .filter((command) => /^spook\.why/.test(command));

  for (const [view, rows] of [
    ["spook.entities", ["entity", "watched.managed", "entity.yaml"]],
    ["spook.watch", ["watchPin", "watchPin.managed", "watchPin.yaml"]],
  ] as const)
    for (const row of rows) {
      assert.deepEqual(offered(view, "spook." + row), ["spook.whyState"]);
      assert.deepEqual(
        offered(view, "spook." + row, { "spook.canAskWhy": false }),
        [],
      );
    }
  for (const row of ["document.on", "document.pinned.off"])
    assert.deepEqual(offered("spook.home", "spook." + row), [
      "spook.whyNotRun",
      "spook.whyState",
    ]);
  assert.deepEqual(offered("spook.home", "spook.document"), []);
  assert.deepEqual(offered("spook.watch", "spook.watchTemplate"), []);
  assert.deepEqual(offered("spook.entities", "spook.device"), []);

  expectPalette("spook.whyState", "spook.connected && spook.canAskWhy");
  expectPalette("spook.whyNotRun", "spook.connected && spook.canAskWhyNot");
});

test("what this would do is asked where somebody writes an automation or script", () => {
  const command = "spook.tryNow";
  const context: Context = {
    "spook.connected": true,
    "spook.canTry": true,
    isWorkspaceTrusted: true,
  };
  const draft = (kind: string) => ({
    ...context,
    resourceScheme: "spook",
    "spook.draftKind": kind,
  });
  const file = {
    ...context,
    resourceScheme: "file",
    "spook.linkedFlows": true,
  };
  const offered = (menu: "editor/context" | "commandPalette", given: Context) =>
    menus[menu].some(
      (item) => item.command === command && applies(item.when, given),
    );

  for (const menu of ["editor/context", "commandPalette"] as const) {
    assert.ok(offered(menu, draft("automation")));
    assert.ok(offered(menu, draft("script")));
    assert.ok(offered(menu, file));
    assert.ok(!offered(menu, draft("scene")));
    assert.ok(!offered(menu, draft("dashboard")));
    assert.ok(!offered(menu, { ...file, "spook.linkedFlows": false }));
    assert.ok(!offered(menu, { ...file, "spook.connected": false }));
  }
  // With an older Spook the palette still has it, to say what it needs.
  const older = { ...draft("automation"), "spook.canTry": false };
  assert.ok(!offered("editor/context", older));
  assert.ok(offered("commandPalette", older));

  const toolbar: { command?: string }[] = menus["editor/title"];
  assert.ok(!toolbar.some((item) => item.command === command));
});

test("leaving a blueprint and comparing a scene are in the text, where they apply", () => {
  const draft = (kind: string, more: Context = {}): Context => ({
    "spook.connected": true,
    isWorkspaceTrusted: true,
    resourceScheme: "spook",
    "spook.draftKind": kind,
    ...more,
  });
  const uses = { "spook.usesBlueprint": true };
  for (const menu of ["editor/context", "commandPalette"] as const) {
    const offered = (command: string, given: Context) =>
      menus[menu].some(
        (item) =>
          item.command === "spook." + command && applies(item.when, given),
      );
    for (const kind of ["automation", "script"]) {
      assert.ok(offered("makeThisMyOwn", draft(kind, uses)));
      assert.ok(!offered("makeThisMyOwn", draft(kind)));
      assert.ok(!offered("compareWithRoom", draft(kind)));

      // One that has a blueprint already is not made into one again.
      assert.ok(offered("makeBlueprint", draft(kind)));
      assert.ok(!offered("makeBlueprint", draft(kind, uses)));
      const away = { "spook.connected": false };
      assert.ok(offered("makeBlueprint", draft(kind, away)));
    }
    assert.ok(!offered("makeBlueprint", draft("scene")));
    const file = { resourceScheme: "file", "spook.linkedFlows": true };
    assert.ok(offered("makeBlueprint", draft("", file)));
    assert.ok(offered("compareWithRoom", draft("scene")));
    assert.ok(!offered("makeThisMyOwn", draft("scene", uses)));
    for (const without of [
      { "spook.connected": false },
      { resourceScheme: "file" },
    ]) {
      const own = draft("automation", { ...uses, ...without });
      assert.ok(!offered("makeThisMyOwn", own));
      assert.ok(!offered("compareWithRoom", draft("scene", without)));
    }
  }
  assert.equal(english("%command.spook.makeThisMyOwn%"), "Make This My Own…");
  assert.equal(
    english("%command.spook.makeBlueprint%"),
    "Make a Blueprint from This…",
  );
  assert.equal(
    english("%command.spook.compareWithRoom%"),
    "Compare with the Room…",
  );
});

test("an icon means one thing, wherever a command shows it", () => {
  const meanings: Record<string, RegExp> = {
    "$(search)": /^(Find|Search) /,
    "$(filter)": /^Filter /,
    "$(eye)": /\bWatch\b/,
    "$(pin)": /^Pin /,
    "$(pinned)": /^Unpin /,
    "$(history)": /Runs|Undo Last Save/,
  };
  const titled = manifest.contributes.commands.flatMap((item) =>
    "icon" in item && typeof item.icon === "string"
      ? [{ icon: item.icon, title: english(item.title) ?? item.title }]
      : [],
  );
  for (const { icon, title } of titled)
    if (icon in meanings) assert.match(title, meanings[icon], icon);

  // And the other way around, for the words that have one icon.
  for (const { icon, title } of titled)
    for (const [word, expected] of [
      ["Filter ", "$(filter)"],
      ["Pin ", "$(pin)"],
      ["Unpin ", "$(pinned)"],
      ["Find Where", "$(references)"],
    ])
      if (title.startsWith(word)) assert.equal(icon, expected, title);
});
