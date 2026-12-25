import { type QuickPickItem, QuickPickItemKind, window } from "vscode";

import { t } from "../i18n.ts";
import { studioHome } from "./home.ts";
import { nameBesideAddress } from "./home-name.ts";
import type { Remote } from "./session.ts";

type Item = QuickPickItem & { command?: string };

export async function homeMenu(
  remote: Remote,
  desktop: boolean,
  canRename: boolean,
) {
  const items: Item[] = [];
  function section(label: string) {
    items.push({ label: t(label), kind: QuickPickItemKind.Separator });
  }
  function add(name: string, icon: string, title: string) {
    items.push({ label: `$(${icon}) ${t(title)}`, command: "spook." + name });
  }
  section("Edit");
  add("openDocument", "go-to-file", "Open by Name…");
  add("showPanel", "layout-sidebar-left", "Show Home Assistant Sidebar");
  // Studio Code Server has the folder itself.
  if (
    remote.home !== studioHome &&
    remote.client.result.capabilities.includes("editor.folder")
  )
    add(
      "openConfigurationFolder",
      "root-folder-opened",
      "Open Configuration Folder",
    );
  add("openAutomation", "file-code", "Open Automation…");
  add("openScript", "file-code", "Open Script…");
  add("openDashboard", "dashboard", "Open Dashboard…");
  if (remote.client.result.capabilities.includes("scene.open"))
    add("openScene", "symbol-color", "Open Scene…");
  section("Explore");
  add("findEntity", "search", "Find Entity…");
  add("entities.focus", "list-tree", "Devices and Entities");
  add("openScratchpad", "beaker", "Open Template Scratchpad");
  add("recentRuns.focus", "history", "Recent Runs");
  add("actions.focus", "list-tree", "Catalog");
  add("icons.focus", "symbol-color", "Icons");
  add("diagnostics.focus", "warning", "Repairs and Logs");
  section("Home Assistant");
  add("openHome", "link-external", "Open Home Assistant");
  add("checkServerConfig", "check", "Check Configuration…");
  add("reloadHome", "refresh", "Reload Configuration…");
  section("Connection");
  add("connect", "arrow-swap", "Switch Home…");
  add("reconnect", "refresh", "Reconnect");
  if (desktop) add("manageHomes", "settings-gear", "Manage Homes…");
  else if (canRename) add("renameHome", "edit", "Rename in Spook…");
  if (remote.home !== studioHome) add("signOut", "sign-out", "Sign Out…");
  add("aiAssistance", "sparkle", "AI Assistance…");
  add("details", "info", "Connection Details");
  add("disconnect", "debug-disconnect", "Disconnect");

  const address =
    remote.home === studioHome ? "Studio Code Server" : remote.address;
  return (
    await window.showQuickPick(items, {
      title: nameBesideAddress(remote) + " · " + address,
    })
  )?.command;
}
