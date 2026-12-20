import { commands, Disposable, Uri, window, workspace } from "vscode";
import { configurationParent } from "./nested-folder.ts";

export function registerConfigurationFolder(): Disposable {
  function nested() {
    const doc = window.activeTextEditor?.document;
    if (!workspace.isTrusted || !doc || doc.isClosed) return false;
    const { uri } = doc;
    if (
      uri.scheme === "spook" ||
      uri.query ||
      uri.fragment ||
      !uri.path.endsWith("/configuration.yaml")
    )
      return false;
    const folder = workspace.getWorkspaceFolder(uri);
    return (
      !!folder &&
      Uri.joinPath(uri, "..").toString().replace(/\/$/, "") !==
        folder.uri.toString().replace(/\/$/, "")
    );
  }
  function refresh() {
    void commands.executeCommand(
      "setContext",
      "spook.nestedConfiguration",
      nested(),
    );
  }

  async function addFolder() {
    if (!workspace.isTrusted) {
      void window.showInformationMessage(
        "Trust this workspace before adding a configuration folder.",
      );
      return;
    }
    const doc = window.activeTextEditor?.document;
    const folders = [...(workspace.workspaceFolders ?? [])];
    if (!doc || !folders.length) {
      void window.showInformationMessage(
        "Open a nested configuration.yaml in the current workspace first.",
      );
      return;
    }
    const version = doc.version;
    const current = () => {
      const roots = workspace.workspaceFolders;
      return (
        workspace.isTrusted &&
        window.activeTextEditor?.document === doc &&
        !doc.isClosed &&
        doc.version === version &&
        roots?.length === folders.length &&
        folders.every(
          (folder, i) => folder.uri.toString() === roots[i].uri.toString(),
        )
      );
    };

    const uri = await configurationParent(doc.uri);
    if (!current()) return;
    if (
      !uri ||
      folders.some((folder) => folder.uri.toString() === uri.toString())
    ) {
      void window.showInformationMessage(
        "Open a nested configuration.yaml in the current workspace first.",
      );
      return;
    }
    const add = "Add Folder";
    const answer = await window.showInformationMessage(
      "Add this Home Assistant configuration folder to the workspace?",
      {
        modal: true,
        detail: [
          uri.toString(),
          "VS Code will keep the current folders and add this folder as a separate root. Adding a second folder creates a multi-root workspace.",
          "Local drafts stay with the original workspace. Link the new folder to Home Assistant separately for live features.",
        ].join("\n\n"),
      },
      add,
    );
    if (answer !== add || !current()) return;
    const confirmed = await configurationParent(doc.uri);
    if (!current() || confirmed?.toString() !== uri.toString()) return;
    if (!workspace.updateWorkspaceFolders(folders.length, 0, { uri }))
      void window.showErrorMessage(
        "VS Code could not add this configuration folder to the workspace.",
      );
  }

  refresh();
  return Disposable.from(
    commands.registerCommand("spook.addConfigurationFolder", addFolder),
    window.onDidChangeActiveTextEditor(refresh),
    workspace.onDidChangeWorkspaceFolders(refresh),
    workspace.onDidGrantWorkspaceTrust(refresh),
  );
}
