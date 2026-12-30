import type { ExtensionContext, Memento, WorkspaceFolder } from "vscode";

import { isStudioFolder, ownFolder } from "../editor/operations/home-folder.ts";
import { writeDown } from "../written.ts";
import { linkPrefix } from "./joined.ts";

// What the link of a folder is kept under, the way it is opened now first.
function linkKeys(folder: WorkspaceFolder, inStudio: boolean) {
  const own = isStudioFolder(folder, inStudio) ? ownFolder : [];
  const uris = new Set([folder.uri.toString(), ...own]);
  return [...uris].map((uri) => linkPrefix + uri);
}

// The home that a person linked a folder to. It counts in every workspace. To
// VS Code, a folder with another creation date is another workspace, where
// nothing is kept yet. On a network share, that date can change at any time.
export function linkedHome(
  state: Pick<Memento, "get">,
  folder: WorkspaceFolder,
  inStudio: boolean,
) {
  return linkKeys(folder, inStudio)
    .map((key) => state.get<string>(key))
    .find(Boolean);
}

// An unlinked folder leaves an empty one. Otherwise an older workspace, which
// still has its own link, would bring that back.
export async function keepLink(
  state: Pick<Memento, "get" | "update">,
  folder: WorkspaceFolder,
  inStudio: boolean,
  home = "",
) {
  const [key, ...others] = linkKeys(folder, inStudio);
  await writeDown<string>(state, key, () => home);
  for (const other of others) await writeDown<string>(state, other, () => "");
}

// Links from before were only kept with their workspace. A memento gives back
// what it was told right away, so all of them count as soon as this returns.
export function shareLinks({ globalState, workspaceState }: ExtensionContext) {
  async function share(name: string) {
    const home = workspaceState.get<string>(name);
    if (home)
      await writeDown<string>(globalState, name, (shared) => shared ?? home);
    await workspaceState.update(name, undefined);
  }

  for (const name of workspaceState.keys())
    if (name.startsWith(linkPrefix))
      // What could not move is still there the next time.
      void share(name).catch(() => undefined);
}
