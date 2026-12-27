import type { Uri } from "vscode";
import {
  FileType,
  Location,
  Position,
  type TextDocument,
  workspace,
  type WorkspaceFolder,
} from "vscode";

import { isRegularFile } from "../configuration/regular-file.ts";
import { linkedFolders, projectUri } from "../configuration/workspace.ts";
import { configurationScheme } from "../workspace/home-workspace.ts";
import { logScheme } from "./log-documents.ts";
import type { LogPlace } from "./log-targets.ts";

export type FolderHost = {
  linked: (folder: WorkspaceFolder) => boolean;
  // A file in the configuration folder of the connected home.
  fileOf: (path: string) => Uri | undefined;
};

// Where a path of this log can be: next to the log, or in what is linked to the
// home that wrote it. A file on disk that is in no folder goes with what is open
// on that disk.
function foldersFor(
  { uri }: TextDocument,
  linked: FolderHost["linked"],
  ofHome: boolean,
) {
  const fromHome = [logScheme, configurationScheme].includes(uri.scheme);
  if (fromHome && !ofHome) return [];
  const own = workspace.getWorkspaceFolder(uri);
  if (own) return [own];
  return linkedFolders(
    fromHome ? linked : (folder) => folder.uri.scheme === uri.scheme,
  );
}

async function isFileOf(
  folder: WorkspaceFolder,
  path: string,
  valid: () => boolean,
) {
  // A folder inside this one can be open too, and of another home.
  const owner = workspace.getWorkspaceFolder(projectUri(folder, path));
  if (owner?.uri.toString() !== folder.uri.toString()) return false;
  return isRegularFile(folder, path, valid).catch(() => false);
}

// The place in a file that a log is about, if that file is there. Two folders
// that both have it say nothing about which one it was.
export async function fileLocation(
  doc: TextDocument,
  { path, line, column }: LogPlace,
  { linked, fileOf }: FolderHost,
  ofHome: boolean,
  valid: () => boolean,
) {
  const found: Uri[] = [];
  for (const folder of foldersFor(doc, linked, ofHome))
    if (await isFileOf(folder, path, valid))
      found.push(projectUri(folder, path));

  const onHome = !found.length && ofHome && valid() ? fileOf(path) : undefined;
  // The home decides about a path itself, also when it leads through a link.
  const stat =
    onHome &&
    (await workspace.fs.stat(onHome).then(undefined, () => undefined));
  if (onHome && stat?.type === FileType.File) found.push(onHome);
  if (found.length === 1 && valid())
    return new Location(found[0], new Position(line - 1, column - 1));
}
