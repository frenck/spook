import { t } from "../../i18n.ts";
import {
  StatusBarAlignment,
  Uri,
  window,
  workspace,
  type ExtensionContext,
} from "vscode";
import { displayName, homeHost } from "../../connection/home.ts";
import type { Remote } from "../../connection/session.ts";
import { configuration } from "../configuration/project.ts";

type Context = Pick<ExtensionContext, "subscriptions">;
type Destination = { name: string; saves: string; autoSaves: string };

// Says where a save goes for as long as the file is in front of you. With
// Auto Save on, a pause in typing is a save.
function saveStatus(
  context: Context,
  id: string,
  title: string,
  destination: (uri: Uri) => Destination | undefined,
) {
  const item = window.createStatusBarItem(id, StatusBarAlignment.Left, 89);
  item.name = title;

  function refresh() {
    const doc = window.activeTextEditor?.document;
    const target = doc && !doc.isClosed && destination(doc.uri);
    if (!doc || !target) {
      if (item.text) {
        item.hide();
        item.text = "";
      }
      return;
    }

    const files = workspace.getConfiguration("files", doc);
    const mode = files.get("autoSave", "off");
    const automatic =
      mode !== "off" &&
      !(
        files.get("autoSaveWorkspaceFilesOnly", false) &&
        !workspace.getWorkspaceFolder(doc.uri)
      );
    const label = (automatic ? t("Auto Save") : t("Save")) + " → ";
    const text = "$(cloud-upload) " + label + target.name;
    if (item.text === text) return;

    item.text = text;
    item.tooltip = automatic ? target.autoSaves : target.saves;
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

// Only the provider knows which individual files a home currently lets us edit.
// Use its latest list for display. Writes still verify access independently.
export function remoteSaveStatus(
  context: Context,
  destination: (uri: Uri) => Remote | undefined,
) {
  return saveStatus(
    context,
    "spook.remoteSave",
    t("Spook remote file destination"),
    (uri) => {
      const remote = workspace.isTrusted && destination(uri);
      if (!remote) return;

      const name = displayName(remote.name, homeHost(remote.home));
      return {
        name,
        saves: t("Save writes this file directly to {0}.", name),
        autoSaves: t(
          "Save and Auto Save write this file directly to {0}.",
          name,
        ),
      };
    },
  );
}

// In Studio Code Server the configuration folder is the home itself, connected
// or not. An ordinary looking folder does not tell anybody that.
export function studioSaveStatus(context: Context) {
  const homes = new Set<string>();
  const refresh = saveStatus(
    context,
    "spook.studioSave",
    t("Spook file destination"),
    (uri) => {
      const folder = workspace.getWorkspaceFolder(uri);
      if (!folder || !homes.has(folder.uri.toString())) return;

      return {
        name: t("your home"),
        saves: t("This folder is your home. Save writes this file there."),
        autoSaves: t(
          "This folder is your home. Save and Auto Save write this file there.",
        ),
      };
    },
  );

  async function look() {
    for (const { uri } of workspace.workspaceFolders ?? [])
      await workspace.fs.stat(Uri.joinPath(uri, configuration)).then(
        () => homes.add(uri.toString()),
        () => homes.delete(uri.toString()),
      );
    refresh();
  }

  context.subscriptions.push(
    workspace.onDidChangeWorkspaceFolders(() => void look()),
  );
  void look();
}
