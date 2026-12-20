import {
  FileType,
  Uri,
  window,
  workspace,
  type ExtensionContext,
  type WorkspaceFolder,
} from "vscode";
import { configuration } from "./project.ts";

function current(folder: WorkspaceFolder) {
  const { uri } = folder;
  return (
    workspace.isTrusted &&
    uri.scheme !== "spook" &&
    !uri.query &&
    !uri.fragment &&
    workspace.workspaceFolders?.some(
      (item) => item.uri.toString() === uri.toString(),
    ) === true
  );
}

export async function isConfigurationFolder(folder: WorkspaceFolder) {
  if (!current(folder)) return false;
  try {
    const stat = await workspace.fs.stat(
      Uri.joinPath(folder.uri, configuration),
    );
    // A symlink can have both the File and SymbolicLink bits set.
    return stat.type === FileType.File && current(folder);
  } catch {
    return false;
  }
}

export function linkOffer(
  context: ExtensionContext,
  linked: (folder: WorkspaceFolder) => boolean,
  configure: (folder: WorkspaceFolder) => Promise<void>,
) {
  const state = context.workspaceState;
  // A re-added folder can have the same URI as a removed root. Keep scan
  // decisions on the folder instance, and only explicit offline choices by URI.
  const scanned = new Map<WorkspaceFolder, "retryable" | "seen">();
  let pending: WorkspaceFolder | undefined;
  let disposed = false;
  let running = false;

  async function offer(folder: WorkspaceFolder) {
    const id = folder.uri.toString();
    const key = "spook.configurationOffline:" + id;
    const eligible = () =>
      !disposed &&
      pending === folder &&
      workspace.workspaceFolders?.includes(folder) &&
      current(folder) &&
      !linked(folder) &&
      !state.get(key);
    if (!eligible()) return;
    // A create event may arrive while the first stat is still in flight.
    scanned.set(folder, "retryable");
    if (!(await isConfigurationFolder(folder))) return;
    if (!eligible()) return;
    scanned.set(folder, "seen");

    const link = "Link Folder…";
    const offline = "Keep Offline";
    const choice = await window.showInformationMessage(
      `Link “${folder.name}” to Home Assistant for live suggestions and entity states? Saving still writes to your files.`,
      link,
      offline,
    );
    if (
      !choice ||
      !eligible() ||
      !(await isConfigurationFolder(folder)) ||
      !eligible()
    )
      return;
    if (choice === offline) await state.update(key, true);
    if (choice === link) await configure(folder);
  }

  // Re-read the folder list after each notification. Another root may have
  // been added or removed while the user was deciding.
  async function scan() {
    try {
      while (!disposed && workspace.isTrusted) {
        const folder = workspace.workspaceFolders?.find(
          (item) => !scanned.has(item),
        );
        if (!folder) return;
        scanned.set(folder, "seen");
        pending = folder;
        try {
          await offer(folder);
        } catch (error) {
          if (!disposed)
            void window.showErrorMessage(
              error instanceof Error
                ? error.message
                : "Could not link the folder.",
            );
        }
      }
    } finally {
      pending = undefined;
      running = false;
    }
  }

  return {
    refresh(created?: WorkspaceFolder) {
      if (disposed || !workspace.isTrusted) return;
      const roots = new Set(workspace.workspaceFolders);
      for (const root of scanned.keys())
        if (!roots.has(root)) scanned.delete(root);
      if (pending && !roots.has(pending)) pending = undefined;
      if (created && scanned.get(created) === "retryable")
        scanned.delete(created);
      if (running) return;
      running = true;
      void scan();
    },
    suppress(folder: WorkspaceFolder) {
      scanned.set(folder, "seen");
      if (pending === folder) pending = undefined;
    },
    dispose() {
      disposed = true;
    },
  };
}
