import { Location, Range, type WorkspaceFolder } from "vscode";

import { projectUri } from "./workspace.ts";

type Place = { line: number; col: number };

// The YAML library counts lines and columns from one, VS Code from zero.
export function rangeBetween(start: Place, end: Place) {
  return new Range(start.line - 1, start.col - 1, end.line - 1, end.col - 1);
}

export function projectLocation(
  folder: WorkspaceFolder,
  { path, start, end }: { path: string; start: Place; end: Place },
) {
  return new Location(projectUri(folder, path), rangeBetween(start, end));
}
