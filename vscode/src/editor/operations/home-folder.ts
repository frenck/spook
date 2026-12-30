import { type Uri, workspace, type WorkspaceFolder } from "vscode";

import { studioHome } from "../../connection/home.ts";
import type { Remote } from "../../connection/session.ts";

// Where the Studio Code Server app has the configuration of its own home.
export const studioPath = "/config";
// VS Code hands out that folder the way it was opened, so also with a slash at
// the end. What is kept about it counts for both.
export const ownFolder = ["file://" + studioPath, "file://" + studioPath + "/"];

// Whether this is that folder. The app can also open another one.
export function isStudioFolder({ uri }: WorkspaceFolder, inStudio: boolean) {
  return (
    inStudio &&
    uri.scheme === "file" &&
    uri.path.replace(/\/$/, "") === studioPath
  );
}

// That folder, when the person has it open there and is at that home.
export function studioFolder(remote: Remote | undefined, inStudio: boolean) {
  if (!workspace.isTrusted || remote?.home !== studioHome) return;
  return workspace.workspaceFolders?.find((folder) =>
    isStudioFolder(folder, inStudio),
  );
}

// The workspace folder of a file, only when that folder certainly is the
// configuration of the connected home. An ordinary folder never is: linking it
// only says where suggestions come from, and it can be a separate checkout.
export function folderOfHome(
  uri: Uri,
  remote: Remote | undefined,
  linked: (folder: WorkspaceFolder) => boolean,
  inStudio: boolean,
): WorkspaceFolder | undefined {
  const folder = workspace.isTrusted && workspace.getWorkspaceFolder(uri);
  if (!remote || !folder || folder.uri.scheme !== uri.scheme) return;
  if (uri.scheme === "spook-config") return linked(folder) ? folder : undefined;

  const own = studioFolder(remote, inStudio);
  return own?.uri.toString() === folder.uri.toString() ? folder : undefined;
}
