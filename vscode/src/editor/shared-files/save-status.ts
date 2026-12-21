import { t } from "../../i18n.ts";
import {
  StatusBarAlignment,
  window,
  workspace,
  type ExtensionContext,
  type Uri,
} from "vscode";
import { displayName, homeHost } from "../../connection/home.ts";
import type { Remote } from "../../connection/session.ts";

// Only the provider knows which individual files a home currently lets us edit.
// Use its latest list for display. Writes still verify access independently.
export function remoteSaveStatus(
  context: Pick<ExtensionContext, "subscriptions">,
  destination: (uri: Uri) => Remote | undefined,
) {
  const item = window.createStatusBarItem(
    "spook.remoteSave",
    StatusBarAlignment.Left,
    89,
  );
  item.name = t("Spook remote file destination");
  function refresh() {
    const doc = window.activeTextEditor?.document;
    const remote =
      doc && !doc.isClosed && workspace.isTrusted && destination(doc.uri);
    if (!doc || !remote) {
      if (item.text) {
        item.hide();
        item.text = "";
      }
      return;
    }
    const name = displayName(remote.name, homeHost(remote.home));
    const files = workspace.getConfiguration("files", doc);
    const mode = files.get("autoSave", "off");
    const automatic =
      mode !== "off" &&
      !(
        files.get("autoSaveWorkspaceFilesOnly", false) &&
        !workspace.getWorkspaceFolder(doc.uri)
      );
    const label = (automatic ? t("Auto Save") : t("Save")) + " → " + name;
    const text = "$(cloud-upload) " + label;
    if (item.text === text) return;
    item.text = text;
    item.tooltip = automatic
      ? t("Save and Auto Save write this file directly to {0}.", name)
      : t("Save writes this file directly to {0}.", name);
    item.accessibilityInformation = { label: item.tooltip };
    item.show();
  }
  context.subscriptions.push(
    item,
    window.onDidChangeActiveTextEditor(refresh),
    workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("files")) refresh();
    }),
  );
  return refresh;
}
