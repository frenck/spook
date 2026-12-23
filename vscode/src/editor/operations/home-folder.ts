import { workspace, type Uri, type WorkspaceFolder } from "vscode";
import { studioHome } from "../../connection/home.ts";
import type { Remote } from "../../connection/session.ts";

// Where the Studio Code Server app has the configuration of its own home.
const studioFolder = "/config";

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

  const own =
    inStudio &&
    remote.home === studioHome &&
    uri.scheme === "file" &&
    folder.uri.path.replace(/\/$/, "") === studioFolder;
  return own ? folder : undefined;
}
