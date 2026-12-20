import {
  commands,
  env,
  QuickPickItemKind,
  window,
  type ExtensionContext,
  type QuickPickItem,
} from "vscode";
import { displayName, studioHome } from "../home.ts";
import type { Remote } from "../session.ts";
import { activityRows, connectionReport, featureGroups } from "./report.ts";

type Item = QuickPickItem & { command?: string; copy?: boolean };

export function registerConnectionDetails(
  context: ExtensionContext,
  current: () => Remote | undefined,
  desktop: boolean,
) {
  async function show() {
    const remote = current();
    if (!remote) {
      const choice = await window.showInformationMessage(
        "Disconnected from Home Assistant. You can still edit local YAML.",
        "Connect",
      );
      if (choice && !current()) await commands.executeCommand("spook.connect");
      return;
    }
    const report = await connectionReport(remote);
    if (current() !== remote) return;
    const { home, client } = remote;
    const { result } = client;
    const studio = home === studioHome;
    const items: Item[] = [
      {
        label: "$(pulse) Test Connection",
        description: report.status,
        detail: studio ? "Studio Code Server" : home,
        command: "spook.testConnection",
      },
      {
        label: "$(account) " + report.identity,
        description: report.permissions,
        command: "spook.connect",
        detail: "Switch Home…",
      },
      {
        label: "$(link-external) Open Home Assistant",
        command: "spook.openHome",
      },
      { label: "$(refresh) Reconnect", command: "spook.reconnect" },
      desktop && !studio
        ? { label: "$(sign-out) Sign Out…", command: "spook.signOut" }
        : {
            label: "$(debug-disconnect) Disconnect",
            command: "spook.disconnect",
          },
    ];
    const activity = client.activity?.();
    if (activity) {
      const rows = activityRows(activity);
      items.push(
        { label: "Session activity", kind: QuickPickItemKind.Separator },
        {
          label: "$(copy) Copy Session Activity",
          detail:
            "Copy the latest counts and latency without home or account details.",
          copy: true,
        },
        ...rows,
      );
    }
    items.push(
      { label: "Versions", kind: QuickPickItemKind.Separator },
      {
        label: "Home Assistant",
        description: displayName(client.homeassistant, "Unknown"),
      },
      {
        label: "$(plug) Copilot and MCP…",
        description: "Server integration · " + report.mcp,
        command: "spook.mcpStatus",
      },
      {
        label: "Spook",
        description: displayName(result.version, "Unknown"),
        detail: `Extension ${context.extension.packageJSON.version} · Protocol ${result.protocol}`,
      },
      { label: "Editor access", kind: QuickPickItemKind.Separator },
      { label: "Local YAML editing", description: "Available offline" },
      { label: "Remote editing", description: "Requires administrator access" },
    );
    for (const supported of [false, true]) {
      const groups = featureGroups(result.capabilities, supported, desktop);
      if (groups.length)
        items.push(
          {
            label: supported
              ? "Supported by this Spook version"
              : "Unavailable on this home · Check for Spook updates and reconnect",
            kind: QuickPickItemKind.Separator,
          },
          ...groups,
        );
    }
    const choice = await window.showQuickPick(items, {
      title: remote.name + " · Connection Details",
      matchOnDescription: true,
      matchOnDetail: true,
    });
    if (!choice || current() !== remote) return;
    if (choice.command) await commands.executeCommand(choice.command);
    else if (choice.copy && client.activity) {
      try {
        const text = activityRows(client.activity())
          .map(({ label, description }) => `${label} · ${description}`)
          .join("\n");
        await env.clipboard.writeText(text);
      } catch {
        void window.showErrorMessage(
          "Could not copy session activity to the clipboard.",
        );
        return;
      }
      void window.showInformationMessage("Session activity copied.");
    }
  }
  context.subscriptions.push(
    commands.registerCommand("spook.details", show),
    commands.registerCommand("spook.testConnection", show),
  );
}
