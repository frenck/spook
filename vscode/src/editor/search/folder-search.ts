import {
  type ExtensionContext,
  type QuickPickItem,
  QuickPickItemKind,
  workspace,
} from "vscode";

import type { Remote } from "../../connection/session.ts";
import { can } from "../../protocol/capabilities.ts";
import {
  type FolderMatch,
  searchFolder,
} from "../configuration-folder/protocol.ts";
import { configurationHome } from "../workspace/home-workspace.ts";
import { textMatches } from "./search-matches.ts";

// What somebody mostly did not write themselves, and can leave out.
export const largeFolders = ["custom_components", "www"];

export type FolderResults = {
  matches: FolderMatch[];
  // More matches than the list holds, or more files than there was time for.
  cut: boolean;
  // Files that are too large, or that the home could not read.
  unread: number;
  failed?: boolean;
};

export const searchesFolder = (remote: Remote) => can(remote, "editor.folder");

// The list has room for this many out of one open file.
const mostOpen = 50;

const isBelow = (folders: string[], path: string) =>
  folders.some((folder) => path.toLowerCase().startsWith(folder + "/"));

// Text that is not saved yet is what somebody has in front of them.
function openMatches(
  context: ExtensionContext,
  home: string,
  query: string,
  skip: string[],
) {
  const found = new Map<string, FolderMatch[]>();
  let cut = false;
  for (const doc of workspace.textDocuments) {
    if (!doc.isDirty || doc.isClosed) continue;
    const place = configurationHome(context, doc.uri);
    if (place?.home !== home) continue;

    const path = doc.uri.path.slice(place.root.path.length + 1);
    if (isBelow(skip, path)) continue;
    // One more than fits, to know whether something is left out.
    const matches = textMatches(doc.getText(), query, mostOpen + 1);
    if (matches.length > mostOpen) cut = true;
    found.set(
      path,
      matches.slice(0, mostOpen).map((match) => ({ path, ...match })),
    );
  }
  return { found, cut };
}

export async function searchConfigurationFolder(
  context: ExtensionContext,
  remote: Remote,
  query: string,
  skip: string[],
): Promise<FolderResults> {
  try {
    const { matches, cut, unread } = await searchFolder(remote, query, skip);
    const open = openMatches(context, remote.home, query, skip);
    return {
      matches: [
        ...[...open.found.values()].flat(),
        ...matches.filter(({ path }) => !open.found.has(path)),
      ],
      cut: cut || open.cut,
      unread,
    };
  } catch {
    return { matches: [], cut: false, unread: 0, failed: true };
  }
}

export function folderRows(matches: FolderMatch[]) {
  const rows: (QuickPickItem & { match?: FolderMatch })[] = [];
  let previous: string | undefined;
  for (const match of matches) {
    if (match.path !== previous)
      rows.push({ label: match.path, kind: QuickPickItemKind.Separator });
    previous = match.path;
    rows.push({
      label: match.preview,
      description: match.path + " · " + (match.line + 1),
      match,
    });
  }
  return rows;
}
