import {
  commands,
  env,
  type ExtensionContext,
  type WebviewPanel,
  window,
} from "vscode";

import { t } from "../../i18n.ts";
import { manifestOf } from "../../manifest.ts";
import { type Away, awayState } from "../away.ts";
import type { ConnectionHost, SavedSignOut } from "../controller.ts";
import { studioHome } from "../home.ts";
import { nameBesideAddress, onHomeNames } from "../home-name.ts";
import type { Remote } from "../session.ts";
import { detailsPage } from "./page.ts";
import { activityRows, connectionReport, reportOf } from "./report.ts";

export function registerConnectionDetails(
  context: ExtensionContext,
  current: () => Remote | undefined,
  desktop: boolean,
  disconnect: (home: string) => void | Promise<void>,
  savedSignOut?: ConnectionHost["savedSignOut"],
) {
  let active:
    | {
        panel: WebviewPanel;
        remote: Remote;
        report?: Awaited<ReturnType<typeof connectionReport>>;
        signOut?: SavedSignOut;
        used?: string;
      }
    | undefined;
  let away: Away | undefined;
  let revision = 0;

  function changed(remote?: Remote, next?: Away) {
    away = next;
    if (!active || active.remote === remote) return;
    if (away) {
      // The home can be gone before it said anything.
      active.report ??= reportOf();
      return render();
    }
    if (remote?.home !== active.remote.home) {
      active.panel.dispose();
      return;
    }
    active.remote = remote;
    void load();
  }

  function render() {
    if (!active?.report) return;
    const { panel, remote, report, signOut, used } = active;
    panel.webview.html = detailsPage(
      remote,
      // The rest of the report is about the home, and still true.
      away
        ? { ...report, latency: undefined, status: awayState(away) }
        : report,
      {
        desktop,
        extension: manifestOf(context).version,
        // Signing out from here needs the session this page was made for.
        canSignOut: !!signOut && !away,
        used,
      },
    );
  }

  function renamed() {
    if (!active?.report) return;
    const { panel, remote, report } = active;
    void panel.webview.postMessage({
      name: nameBesideAddress(remote),
      status: away ? awayState(away) : report.status,
    });
  }

  async function load() {
    const shown = active;
    if (!shown) return;
    const { remote } = shown;
    const request = ++revision;
    const report = await connectionReport(remote);
    if (request !== revision || active !== shown || current() !== remote)
      return;
    shown.report = report;
    shown.signOut =
      desktop && remote.home !== studioHome
        ? savedSignOut?.(remote)
        : undefined;
    render();
  }

  async function show() {
    const remote = current();
    if (!remote && active && away) return active.panel.reveal();
    if (active && active.remote !== remote) changed(remote);
    if (!remote) {
      const choice = await window.showInformationMessage(
        t("Disconnected from Home Assistant. You can still edit local YAML."),
        t("Connect"),
      );
      if (choice && !current()) await commands.executeCommand("spook.connect");
      return;
    }
    if (active) active.panel.reveal();
    else open(remote);
    await load();
  }

  function open(remote: Remote) {
    const panel = window.createWebviewPanel(
      "spook.connectionDetails",
      t("Connection Details"),
      window.activeTextEditor?.viewColumn ?? 1,
      {
        enableScripts: true,
        localResourceRoots: [],
        enableCommandUris: false,
      },
    );
    const opened: NonNullable<typeof active> = { panel, remote };
    active = opened;
    panel.onDidDispose(() => {
      if (active === opened) active = undefined;
    });
    const actions = new Set([
      "connect",
      "openHome",
      "reconnect",
      "mcpStatus",
      "reportProblem",
    ]);
    const displayed = () =>
      active === opened &&
      panel.visible &&
      (away ? away.home : current()?.home) === opened.remote.home &&
      (!!away || current() === opened.remote);
    panel.webview.onDidReceiveMessage(async (action: unknown) => {
      if (typeof action !== "string" || !displayed()) return;
      opened.used = action;
      const { client, home } = opened.remote;
      if (action === "disconnect") return disconnect(home);
      if (action === "signOut") {
        try {
          await active?.signOut?.(displayed);
        } catch {
          if (displayed())
            void window.showErrorMessage(
              t("Could not sign out. Check your saved sign-in and try again."),
            );
        }
        return;
      }
      if (action === "test") {
        if (away) await commands.executeCommand("spook.tryAgain");
        else await show();
      } else if (action === "copy" && client.activity) {
        try {
          const text = activityRows(client.activity())
            .map(({ label, description }) => `${label} · ${description}`)
            .join("\n");
          await env.clipboard.writeText(text);
          if (active === opened)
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

  context.subscriptions.push(
    { dispose: () => changed() },
    onHomeNames(renamed),
    commands.registerCommand("spook.details", show),
  );
  return changed;
}
