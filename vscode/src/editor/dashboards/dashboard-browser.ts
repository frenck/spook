import { commands, env, type TextDocument, Uri, window } from "vscode";

import { browserHome } from "../../connection/browser.ts";
import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import type { Draft, EditorAPI } from "../drafts/draft.ts";
import { dashboardLink } from "./dashboard-link.ts";
import { isDashboardId } from "./dashboard-path.ts";

export async function showDashboard(
  doc: TextDocument,
  draft: Draft,
  api: EditorAPI | undefined,
  destination: "beside" | "external" | "copy",
  valid: () => boolean,
) {
  const editor = window.activeTextEditor;
  if (editor?.document !== doc) return;
  const version = doc.version;
  const offset = doc.offsetAt(editor.selection.active);
  const base = await browserHome(draft.home);
  const current = () =>
    valid() &&
    !doc.isClosed &&
    doc.version === version &&
    window.activeTextEditor === editor;
  if (!base || !current()) return;
  const { url, view } = await dashboardLink(
    draft,
    doc.getText(),
    offset,
    api,
    base,
  );
  return visitDashboard(
    destination,
    url,
    view ? t("saved view") : t("saved dashboard"),
    current,
  );
}

export async function visitDashboard(
  destination: "beside" | "external" | "copy",
  url: string,
  label: string,
  current: () => boolean,
) {
  if (!current()) return;
  if (destination === "copy") {
    await env.clipboard.writeText(url);
    window.setStatusBarMessage("$(link) " + t("Copied {0} link", label), 4000);
    return;
  }
  window.setStatusBarMessage(
    "$(browser) " + t("Opening {0} in Home Assistant", label),
    4000,
  );
  const browser = "workbench.action.browser.open";
  if (
    destination === "beside" &&
    (await commands.getCommands(true)).includes(browser)
  ) {
    if (!current()) return;
    try {
      await commands.executeCommand(browser, {
        url,
        openToSide: true,
        reuseUrlFilter: url,
      });
      return;
    } catch {
      // The command can be present in a host without browser support.
    }
  }
  if (current() && !(await env.openExternal(Uri.parse(url))))
    throw new Error(t("Could not open the dashboard in Home Assistant."));
}

export async function showGeneratedDashboard(
  remote: Remote,
  id: string,
  current: () => Remote | undefined,
) {
  if (current() !== remote || !isDashboardId(id)) return;
  const open = t("View in Home Assistant");
  const answer = await window.showInformationMessage(
    t(
      "Home Assistant generates “{0}”. There is no saved dashboard configuration to edit.",
      id,
    ),
    open,
  );
  if (!answer || current() !== remote) return;
  const base = await browserHome(remote.home);
  if (!base || current() !== remote) return;
  if (!(await env.openExternal(Uri.parse(new URL(id, base).href))))
    throw new Error(t("Could not open the dashboard in Home Assistant."));
}
