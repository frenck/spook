import { t } from "../../i18n.ts";
import {
  commands,
  env,
  window,
  type ExtensionContext,
  type WebviewPanel,
} from "vscode";
import { studioHome } from "../home.ts";
import type { ConnectionHost, SavedSignOut } from "../controller.ts";
import type { Remote } from "../session.ts";
import { activityRows, connectionReport } from "./report.ts";
import { detailsPage } from "./page.ts";

export function registerConnectionDetails(
  context: ExtensionContext,
  current: () => Remote | undefined,
  desktop: boolean,
  disconnect: (home: string) => void,
  savedSignOut?: ConnectionHost["savedSignOut"],
) {
  let active:
    | {
        panel: WebviewPanel;
        remote: Remote;
        signOut?: SavedSignOut;
      }
    | undefined;
  let revision = 0;
  function changed(remote?: Remote) {
    if (active && active.remote !== remote) active.panel.dispose();
  }
  async function show() {
    const remote = current();
    changed(remote);
    if (!remote) {
      const choice = await window.showInformationMessage(
        t("Disconnected from Home Assistant. You can still edit local YAML."),
        t("Connect"),
      );
      if (choice && !current()) await commands.executeCommand("spook.connect");
      return;
    }
    const panel =
      active?.panel ??
      window.createWebviewPanel(
        "spook.connectionDetails",
        t("Connection Details"),
        window.activeTextEditor?.viewColumn ?? 1,
        {
          enableScripts: true,
          localResourceRoots: [],
          enableCommandUris: false,
        },
      );
    if (active) panel.reveal();
    else {
      active = { panel, remote };
      panel.onDidDispose(() => {
        if (active?.panel === panel) active = undefined;
      });
      const actions = new Set([
        "connect",
        "openHome",
        "reconnect",
        "mcpStatus",
      ]);
      const displayed = () =>
        active?.panel === panel && current() === remote && panel.visible;
      panel.webview.onDidReceiveMessage(async (action: unknown) => {
        if (typeof action !== "string" || !displayed()) return;
        if (action === "disconnect") return disconnect(remote.home);
        if (action === "signOut") {
          try {
            await active?.signOut?.(displayed);
          } catch {
            if (displayed())
              void window.showErrorMessage(
                t(
                  "Could not sign out. Check your saved sign-in and try again.",
                ),
              );
          }
          return;
        }
        if (action === "test") return show();
        if (action === "copy" && remote.client.activity) {
          try {
            const text = activityRows(remote.client.activity())
              .map(({ label, description }) => `${label} · ${description}`)
              .join("\n");
            await env.clipboard.writeText(text);
            if (active?.panel === panel)
              void window.showInformationMessage(t("Session activity copied."));
          } catch {
            void window.showErrorMessage(
              t("Could not copy session activity to the clipboard."),
            );
          }
        } else if (actions.has(action))
          await commands.executeCommand("spook." + action);
      });
    }
    const request = ++revision;
    const report = await connectionReport(remote);
    if (request !== revision || active?.panel !== panel || current() !== remote)
      return;
    active.signOut =
      desktop && remote.home !== studioHome
        ? savedSignOut?.(remote)
        : undefined;
    panel.webview.html = detailsPage(
      remote,
      report,
      desktop,
      context.extension.packageJSON.version,
      !!active.signOut,
    );
  }
  context.subscriptions.push(
    { dispose: () => changed() },
    commands.registerCommand("spook.details", show),
    commands.registerCommand("spook.testConnection", show),
  );
  return changed;
}
