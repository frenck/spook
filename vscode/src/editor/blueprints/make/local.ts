import {
  FileSystemError,
  type TextDocument,
  Uri,
  workspace,
  type WorkspaceFolder,
} from "vscode";

import { folderOf } from "../../configuration/workspace.ts";
import { configurationScheme } from "../../workspace/home-workspace.ts";

type Linked = (folder: WorkspaceFolder) => boolean;

// The folder on this computer that somebody linked to the home. For a draft
// that is the only one there is: with more, nobody knows which one is meant.
export function localFolder(doc: TextDocument, linked: Linked) {
  const isLocal = (folder: WorkspaceFolder) =>
    folder.uri.scheme !== configurationScheme && linked(folder);

  const own = folderOf(doc.uri);
  if (own) return isLocal(own) ? own : undefined;
  const folders = (workspace.workspaceFolders ?? []).filter(isLocal);
  return folders.length === 1 ? folders[0] : undefined;
}

const uriIn = ({ uri }: WorkspaceFolder, file: string) =>
  Uri.joinPath(uri, ...file.split("/"));

export async function isInFolder(folder: WorkspaceFolder, file: string) {
  try {
    await workspace.fs.stat(uriIn(folder, file));
    return true;
  } catch (error) {
    if (error instanceof FileSystemError && error.code === "FileNotFound")
      return false;
    throw error;
  }
}

// The folder can also be the one of the home itself, over the network. Then the
// file is there already once the home has it, and it is not written again.
export async function writeInFolder(
  folder: WorkspaceFolder,
  file: string,
  text: string,
) {
  const uri = uriIn(folder, file);
  if (!(await isInFolder(folder, file)))
    await workspace.fs.writeFile(uri, new TextEncoder().encode(text));
  return uri;
}
