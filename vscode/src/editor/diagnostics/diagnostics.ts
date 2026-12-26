import { commands, env, type ExtensionContext, type Uri, window } from "vscode";

import type { Away } from "../../connection/away.ts";
import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import { registerLogActions } from "../logs/log-actions.ts";
import { logOrigin } from "../logs/log-origin.ts";
import { registerLogs } from "../logs/open-log.ts";
import { explain } from "./chat.ts";
import { detailPanel, type OpenDocument } from "./detail-panel.ts";
import { DiagnosticLinks, type OpenLocation } from "./diagnostic-links.ts";
import { logDetails, repairDetails } from "./diagnostics-model.ts";
import type { Node } from "./diagnostics-tree.ts";
import { DiagnosticsView } from "./diagnostics-view.ts";
import { chooseFilters } from "./filters.ts";
import { forSharing } from "./redaction.ts";

async function copyDetails({ row }: Node) {
  if (!row) return;
  await env.clipboard.writeText(
    forSharing(
      row.type === "repair" ? repairDetails(row.item) : logDetails(row.item),
    ),
  );
  window.setStatusBarMessage("$(check) " + t("Copied to clipboard"), 2500);
}

export function registerDiagnostics(
  context: ExtensionContext,
  openLocation: OpenLocation,
  openDocument: OpenDocument,
  welcomeVisible: (visible: boolean) => void,
) {
  const view = new DiagnosticsView({
    onStop: () => links.clearHint(),
    onHomeLost: () => detail.homeLost(),
    onHomeChange: () => {
      detail.close();
      logs.clear();
    },
    onVisible: welcomeVisible,
  });
  const links = new DiagnosticLinks(view, openLocation);
  const detail = detailPanel(view, links, openDocument);
  const logs = registerLogs(context, view);
  const origin = (uri: Uri) => logOrigin(context, logs, uri, view.remote);
  registerLogActions(context, view, origin, detail.show);

  async function refresh() {
    if (view.away) return commands.executeCommand("spook.tryAgain");
    if (!view.remote) {
      void window.showInformationMessage(
        t("Connect to Home Assistant to see its repairs and logs."),
      );
      return;
    }
    if (view.visible) return view.refresh();
    // Showing the view refreshes it through the visibility handler.
    await commands.executeCommand("spook.diagnostics.focus");
  }

  context.subscriptions.push(
    commands.registerCommand("spook.refreshDiagnostics", refresh),
    commands.registerCommand("spook.filterDiagnostics", () =>
      chooseFilters(view),
    ),
    commands.registerCommand("spook.showDiagnostic", detail.show),
    commands.registerCommand("spook.openReportedYaml", (node?: Node) =>
      links.openYaml(node),
    ),
    commands.registerCommand("spook.askAboutDiagnostic", (selected?: Node) => {
      const row = view.latest(selected)?.row;
      return row && explain(row);
    }),
    commands.registerCommand("spook.copyDiagnostic", (selected?: Node) => {
      const node = view.latest(selected);
      return node && copyDetails(node);
    }),
    commands.registerCommand("spook.openDiagnosticsInHome", (node?: Node) =>
      links.openInHome(node),
    ),
    commands.registerCommand("spook.openRepairLink", (node?: Node) =>
      links.openLink(node),
    ),
    commands.registerCommand("spook.openDiagnosticIntegration", (node?: Node) =>
      links.openIntegration(node),
    ),
    view,
    { dispose: () => detail.close() },
  );
  welcomeVisible(view.visible);
  return {
    update: (remote?: Remote, lost?: Away) => view.update(remote, lost),
    showLogs: (remote: Remote) => view.showLogs(remote),
    logOrigin: origin,
  };
}
