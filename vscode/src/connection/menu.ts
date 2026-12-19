import { QuickPickItemKind, window, type QuickPickItem } from "vscode";
import { studioHome } from "./home.ts";
import type { Remote } from "./session.ts";

type Item = QuickPickItem & { command?: string };

export async function homeMenu(
  remote: Remote,
  mounted: boolean,
  desktop: boolean,
) {
  const items: Item[] = [];
  function section(label: string) {
    items.push({ label, kind: QuickPickItemKind.Separator });
  }
  function add(name: string, icon: string, title: string) {
    items.push({ label: `$(${icon}) ${title}`, command: "spook." + name });
  }
  section("Edit");
  add("openDocument", "go-to-file", "Open…");
  if (!mounted) {
    add("showExplorer", "files", "Show Home in Explorer");
    if (desktop && remote.client.result.capabilities.includes("editor.files"))
      add("openWorkspace", "root-folder-opened", "Open Home as Workspace…");
  }
  add("openAutomation", "file-code", "Open Automation…");
  add("openScript", "file-code", "Open Script…");
  add("openDashboard", "dashboard", "Open Dashboard…");
  section("Explore");
  add("findEntity", "search", "Find Entity…");
  add("showEntities", "list-tree", "Browse Entities");
  add("showAutomationRuns", "history", "Automation Runs");
  add("showActions", "list-tree", "Browse Actions");
  add("showIcons", "symbol-color", "Browse Icons");
  add("showDiagnostics", "warning", "Repairs and Logs");
  section("Home Assistant");
  add("openHome", "link-external", "Open Home Assistant");
  add("checkServerConfig", "check", "Check Configuration…");
  add("reloadHome", "refresh", "Reload Configuration…");
  section("Connection");
  add("connect", "arrow-swap", "Switch Home…");
  add("reconnect", "refresh", "Reconnect");
  if (desktop) add("manageHomes", "settings-gear", "Manage Homes…");
  if (remote.home !== studioHome) add("signOut", "sign-out", "Sign Out…");
  add("mcpStatus", "plug", "Copilot and MCP…");
  add("details", "info", "Connection Details");
  add("disconnect", "debug-disconnect", "Disconnect");

  const address =
    remote.home === studioHome ? "Studio Code Server" : remote.home;
  return (
    await window.showQuickPick(items, { title: remote.name + " · " + address })
  )?.command;
}
