import { commands, Disposable, type ExtensionContext, window } from "vscode";

import { setContext } from "../context-key.ts";
import { openConfigurationFolder } from "../editor/configuration-folder/open.ts";
import { t } from "../i18n.ts";
import { showAgentTools, showAssistance } from "./assistance.ts";
import type { Away } from "./away.ts";
import { openHome } from "./browser.ts";
import type { ConnectionController } from "./controller.ts";
import type { Home } from "./home.ts";
import type { ConnectionHost } from "./host.ts";
import { openHomeTab } from "./integrated-browser.ts";
import type { registerMcp } from "./mcp/provider.ts";
import { showMcpStatus } from "./mcp/status.ts";
import { homeMenu } from "./menu.ts";
import type { Remote } from "./session.ts";
import type { Unready } from "./status-bar.ts";

type Current = () => Remote | undefined;

// A person selected Connect. That opens the home: its folder in a window
// without one, and on a desktop its dashboards next to the editor.
export function homeSelection(
  {
    select,
    offer,
    isOnIt,
  }: Pick<ConnectionController, "select" | "offer" | "isOnIt">,
  desktop: boolean,
  current: Current,
  // Says whether the window starts over, and then the new one goes on.
  openFolder: (remote: Remote) => Promise<boolean>,
) {
  return async function connect(requested?: Home) {
    // The controller shares a pending picker. Only one caller should open
    // the workspace, and an unanswered new-window offer must not block a switch.
    if (isOnIt(requested)) return;
    const remote = await select(requested, { again: connect, quiet: true });
    if (!remote || (await openFolder(remote))) return remote;

    offer(remote);
    if (desktop) await openHomeTab(remote, current, true);
    return remote;
  };
}

// What the status bar, the menus and the Command Palette do with the connection.
// Every other extension can run these commands too, and gets what they return.
// So none of them returns the connection, which can do all an administrator can.
export function connectionCommands(
  context: ExtensionContext,
  {
    host,
    connection: { select, disconnect, tryAgain },
    current,
    away,
    unready,
    connect,
    mcpStatus,
    assistanceContext,
    hasDrafts,
  }: {
    host: ConnectionHost;
    connection: ConnectionController;
    current: Current;
    away: () => Away | undefined;
    unready: () => Unready | undefined;
    connect: (requested?: Home) => Promise<Remote | undefined>;
    mcpStatus: ReturnType<typeof registerMcp>["status"];
    assistanceContext: Parameters<typeof showAssistance>[3];
    hasDrafts: Parameters<typeof openConfigurationFolder>[3];
  },
) {
  async function menu() {
    if (away()) return tryAgain();
    const remote = current();
    if (!remote) {
      await connect(unready()?.place);
      return;
    }
    // A pasted token is not remembered, and neither is a name for its home.
    const saved = host.desktop ? [] : ((await host.savedHomes?.()) ?? []);
    const command = await homeMenu(
      remote,
      host.desktop,
      saved.some(({ home }) => home === remote.home),
    );
    if (command === "spook.renameHome") return host.renameHome?.(remote.home);
    if (command && current() === remote) await commands.executeCommand(command);
  }

  async function openBrowser() {
    const remote = current();
    if (!remote) return;
    try {
      await openHome(remote.home);
    } catch {
      void window.showErrorMessage(
        t("Check the Home Assistant browser address."),
      );
    }
  }

  return Disposable.from(
    commands.registerCommand("spook.connection", menu),
    commands.registerCommand("spook.remoteHome", menu),
    commands.registerCommand("spook.connect", async () => {
      await connect();
    }),
    commands.registerCommand("spook.disconnect", () => disconnect()),
    commands.registerCommand("spook.aiAssistance", () =>
      showAssistance(context, current, mcpStatus, assistanceContext),
    ),
    commands.registerCommand("spook.mcpStatus", async () => {
      const remote = current();
      if (remote)
        await showMcpStatus(remote, await mcpStatus(), current, () =>
          showAgentTools(remote, current),
        );
    }),
    commands.registerCommand("spook.showPanel", async () => {
      await setContext("spook.panelAvailable", true);
      await commands.executeCommand(
        current() || away()?.since
          ? "spook.home.focus"
          : "spook.entities.focus",
      );
    }),
    commands.registerCommand("spook.showOutline", () =>
      commands.executeCommand("spook.documentOutline.focus"),
    ),
    commands.registerCommand("spook.openHomeTab", () => {
      const remote = current();
      if (remote) return openHomeTab(remote, current);
    }),
    commands.registerCommand("spook.openHome", openBrowser),
    commands.registerCommand("spook.openConfigurationFolder", async () => {
      const remote = current() ?? (await select());
      if (remote)
        await openConfigurationFolder(context, remote, current, hasDrafts);
    }),
  );
}
