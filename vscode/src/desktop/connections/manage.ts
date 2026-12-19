import type { Home } from "../../connection/home.ts";
import { cleanName, maxNameLength, type Homes } from "../homes.ts";
import type { Session } from "../oauth.ts";

// Three ways to let go of a home, and they are not the same:
// - sign out: revoke the session in Home Assistant, then forget it here;
// - forget: drop it from this device only, the session stays valid in
//   Home Assistant until someone revokes it there;
// - rename: keep everything, change what the pickers call it.
// None of them touch drafts, those live under their own keys.

export type Action = "rename" | "signOut" | "forget";

export type ConnectionUI = {
  pickHome(homes: Home[], title: string): PromiseLike<Home | undefined>;
  pickAction(home: Home): PromiseLike<Action | undefined>;
  askName(
    home: Home,
    validate: (value: string) => string | undefined,
  ): PromiseLike<string | undefined>;
  confirmForget(home: Home): PromiseLike<boolean>;
  info(message: string): void;
  warn(message: string): void;
};

export type ConnectionDeps = {
  homes: Pick<Homes, "list" | "get" | "rename" | "forget">;
  ui: ConnectionUI;
  revoke(home: string, session: Session): Promise<void>;
  confirmNetwork(home: string): Promise<boolean>;
  // Closes the live connection, if any, to a home that is no longer remembered.
  disconnect(home: string): void;
};

export function homeLabel(entry: Home) {
  return entry.name || new URL(entry.home).host;
}

export function validateName(value: string) {
  if (value.trim().length > maxNameLength)
    return `Use at most ${maxNameLength} characters.`;
  return undefined;
}

async function choose(deps: ConnectionDeps, title: string) {
  const list = await deps.homes.list();
  if (!list.length) {
    deps.ui.info("No Home Assistant homes are remembered on this device.");
    return;
  }
  return deps.ui.pickHome(list, title);
}

export async function renameHome(deps: ConnectionDeps, home?: Home) {
  home ??= await choose(deps, "Rename a Home Assistant home");
  if (!home) return;

  const name = await deps.ui.askName(home, validateName);
  if (name === undefined) return;

  if (!(await deps.homes.rename(home.home, name))) {
    deps.ui.warn(`${home.home} is no longer remembered.`);
    return;
  }

  const cleaned = cleanName(name);
  deps.ui.info(
    cleaned
      ? `Renamed ${home.home} to ${cleaned}.`
      : `Removed the name of ${home.home}.`,
  );
}

export async function signOutHome(deps: ConnectionDeps, home?: Home) {
  home ??= await choose(deps, "Sign out of Home Assistant");
  if (!home) return;

  const saved = await deps.homes.get(home.home);
  if (!saved || !(await deps.confirmNetwork(saved.home))) return;

  // Revoke first: once forgotten, there is no token left to revoke with.
  try {
    await deps.revoke(saved.home, saved);
  } catch {
    deps.ui.warn(
      "Signed out locally. Revoke the session in your Home Assistant profile.",
    );
  }

  deps.disconnect(saved.home);
  await deps.homes.forget(saved.home);
  deps.ui.info(`Signed out of ${saved.home}.`);
}

export async function forgetHome(deps: ConnectionDeps, home?: Home) {
  home ??= await choose(deps, "Forget a Home Assistant home");
  if (!home || !(await deps.ui.confirmForget(home))) return;

  deps.disconnect(home.home);
  if (!(await deps.homes.forget(home.home))) return;

  deps.ui.info(
    `Forgot ${home.home} on this device. Its session stays valid until you revoke it in your Home Assistant profile.`,
  );
}

export async function manageHomes(deps: ConnectionDeps) {
  const home = await choose(deps, "Manage Home Assistant homes");
  if (!home) return;

  const action = await deps.ui.pickAction(home);
  if (action === "rename") return renameHome(deps, home);
  if (action === "signOut") return signOutHome(deps, home);
  if (action === "forget") return forgetHome(deps, home);
}
