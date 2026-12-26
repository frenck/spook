import { FileType, Uri, workspace } from "vscode";

import { configuration, resolvePath } from "./paths.ts";
import { folderOf } from "./workspace.ts";

// Inspect only the path selected by the user, never sibling directories.
export async function configurationParent(uri: Uri): Promise<Uri | undefined> {
  const owner = folderOf(uri);
  if (!owner || owner.uri.query || owner.uri.fragment) return;
  const ownerId = owner.uri.toString();
  const prefix = owner.uri.path.replace(/\/$/, "") + "/";
  if (!uri.path.startsWith(prefix)) return;
  const path = uri.path.slice(prefix.length);
  if (
    !path.endsWith("/" + configuration) ||
    /[%?#]/.test(path) ||
    resolvePath("", path) !== path
  )
    return;

  const parts = path.split("/").slice(0, -1);
  const parent = Uri.joinPath(owner.uri, ...parts);
  function current() {
    const roots = workspace.workspaceFolders;
    return (
      folderOf(uri)?.uri.toString() === ownerId &&
      roots?.some((root) => root.uri.toString() === ownerId) &&
      !roots.some(
        ({ uri: root }) =>
          root.scheme === parent.scheme &&
          root.authority === parent.authority &&
          root.path.replace(/\/$/, "") === parent.path,
      )
    );
  }
  if (!current()) return;
  try {
    let directory = owner.uri;
    for (const part of parts) {
      directory = Uri.joinPath(directory, part);
      const { type } = await workspace.fs.stat(directory);
      if (type !== FileType.Directory || !current()) return;
    }
    const { type } = await workspace.fs.stat(uri);
    if (type === FileType.File && current()) return parent;
  } catch {
    // Removed or inaccessible paths cannot become configuration roots.
  }
}
