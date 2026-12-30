import type { ExtensionContext, Memento } from "vscode";

import { writeDown } from "../written.ts";

export const linkPrefix = "spook.configurationHome:";

type State = Pick<Memento, "get" | "update">;

// The home that a person linked a folder to. It counts in every workspace. To
// VS Code, a folder with another creation date is another workspace, where
// nothing is kept yet. On a network share, that date can change at any time.
export function linkedHome(state: Pick<Memento, "get">, uri: string) {
  return state.get<string>(linkPrefix + uri);
}

// An unlinked folder leaves an empty one. Otherwise an older workspace, which
// still has its own link, would bring that back.
export async function keepLink(state: State, uri: string, home = "") {
  await writeDown<string>(state, linkPrefix + uri, () => home);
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
