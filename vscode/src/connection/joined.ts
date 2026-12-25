import type { Memento } from "vscode";

import { writeDown } from "../written.ts";

// Two homes that turned out to be one keep one key. Workspaces can still have
// drafts and links under the other one, and find out here where those belong.
const key = "spook.joinedHomes";
// The home that a window of this workspace was connected to.
export const connectedHomeKey = "spook.connectedHome";
const linkPrefix = "spook.configurationHome:";

export type JoinedHomes = Readonly<Record<string, string>>;
type State = Pick<Memento, "get" | "update">;

export function joinedHomes(state: Pick<Memento, "get">): JoinedHomes {
  const joined = state.get<JoinedHomes>(key);
  return joined && typeof joined === "object" ? joined : {};
}

export async function rememberJoined(state: State, from: string, into: string) {
  await writeDown<JoinedHomes>(state, key, () => {
    const joined = Object.entries(joinedHomes(state)).map(
      ([old, home]): [string, string] => [old, home === from ? into : home],
    );
    return { ...Object.fromEntries(joined), [from]: into };
  });
}

// A home that is forgotten takes its other keys along.
export async function forgetJoined(state: State, home: string) {
  if (!Object.values(joinedHomes(state)).includes(home)) return;

  await writeDown<JoinedHomes>(state, key, () => {
    const joined = Object.entries(joinedHomes(state));
    return Object.fromEntries(joined.filter(([, into]) => into !== home));
  });
}

// Before anything in this window reads them. A memento gives back what it was
// told right away, also while it is still writing that down.
export function moveWorkspaceLinks(
  state: Pick<Memento, "get" | "update" | "keys">,
  joined: JoinedHomes,
) {
  for (const name of state.keys()) {
    if (name !== connectedHomeKey && !name.startsWith(linkPrefix)) continue;
    const home = state.get<string>(name);
    if (home && joined[home]) void state.update(name, joined[home]);
  }
}
