import { browserHome } from "../../connection/browser.ts";
import { commands, env, Uri, window, type TextDocument } from "vscode";
import { dashboardLink } from "./dashboard-link.ts";
import type { Draft, EditorAPI } from "../drafts/draft.ts";

export async function showDashboard(
  doc: TextDocument,
  draft: Draft,
  api: EditorAPI | undefined,
  destination: "beside" | "external" | "copy",
) {
  const editor = window.activeTextEditor;
  if (editor?.document !== doc) return;
  const version = doc.version;
  const offset = doc.offsetAt(editor.selection.active);
  const base = await browserHome(draft.home);
  if (!base || doc.isClosed || doc.version !== version) return;
  const { url, view } = await dashboardLink(
    draft,
    doc.getText(),
    offset,
    api,
    base,
  );
  if (
    doc.isClosed ||
    doc.version !== version ||
    window.activeTextEditor !== editor
  )
    return;

  const label = view ? "saved view" : "saved dashboard";
  if (destination === "copy") {
    await env.clipboard.writeText(url);
    window.setStatusBarMessage("$(link) Copied " + label + " link", 4000);
    return;
  }
  window.setStatusBarMessage(
    "$(browser) Opening " + label + " in Home Assistant",
    4000,
  );
  const browser = "workbench.action.browser.open";
  if (
    destination === "beside" &&
    (await commands.getCommands(true)).includes(browser)
  ) {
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
  if (!(await env.openExternal(Uri.parse(url))))
    throw new Error("Could not open the saved dashboard.");
}
