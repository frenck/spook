import { FileType, Uri, workspace, type WorkspaceFolder } from "vscode";

// Whether a path is a file of this folder. A step on the way that is a link can
// lead anywhere, so only plain folders count. Stops when it no longer matters.
export async function isRegularFile(
  { uri }: WorkspaceFolder,
  path: string,
  fresh: () => boolean,
) {
  let target = uri;
  for (const part of path.split("/")) {
    const { type } = await workspace.fs.stat(target);
    if (!fresh() || type !== FileType.Directory) return false;
    target = Uri.joinPath(target, part);
  }
  const { type } = await workspace.fs.stat(target);
  return fresh() && type === FileType.File;
}
