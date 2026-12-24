import {
  QuickPickItemKind,
  workspace,
  type ExtensionContext,
  type QuickPickItem,
} from "vscode";
import type { Remote } from "../../connection/session.ts";
import {
  searchFolder,
  type FolderMatch,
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

export const searchesFolder = (remote: Remote) =>
  remote.client.result.capabilities.includes("editor.folder");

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
  for (const doc of workspace.textDocuments) {
    if (!doc.isDirty || doc.isClosed) continue;
    const place = configurationHome(context, doc.uri);
    if (place?.home !== home) continue;

    const path = doc.uri.path.slice(place.root.path.length + 1);
    if (isBelow(skip, path)) continue;
    found.set(
      path,
      textMatches(doc.getText(), query, 50).map((match) => ({
        path,
        ...match,
      })),
    );
  }
  return found;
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
        ...[...open.values()].flat(),
        ...matches.filter(({ path }) => !open.has(path)),
      ],
      cut,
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
