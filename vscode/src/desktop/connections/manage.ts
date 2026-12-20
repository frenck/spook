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
  info(message: string): void;
  warn(message: string): void;
};

export type ConnectionDeps = {
  homes: Pick<Homes, "choices" | "forget">;
  ui: ConnectionUI;
  revoke(home: string, session: Session): Promise<void>;
  confirmNetwork(home: string): Promise<boolean>;
  depart(
    home: string,
    action: "signOut" | "forget",
    leave: () => Promise<void>,
  ): Promise<void>;
  // Closes the live connection, if any, to a home that is no longer remembered.
  disconnect(home: string): void;
  clearPins(home: string): Promise<void>;
};

export function homeLabel(entry: Home) {
  return entry.name || new URL(entry.home).host;
}

export function validateName(value: string) {
  if (value.trim().length > maxNameLength)
    return `Use at most ${maxNameLength} characters.`;
  return undefined;
}

type Choice = Awaited<ReturnType<Homes["choices"]>>[number];

async function choose(deps: ConnectionDeps, title: string) {
  const list = await deps.homes.choices();
  if (!list.length) {
    deps.ui.info("No Home Assistant homes are remembered on this device.");
    return;
  }
  const selected = await deps.ui.pickHome(
    list.map(({ entry }) => entry),
    title,
  );
  return list.find(({ entry }) => entry.home === selected?.home);
}

export async function renameHome(deps: ConnectionDeps, choice?: Choice) {
  choice ??= await choose(deps, "Rename a Home Assistant home");
  if (!choice) return;

  const { entry: home } = choice;
  const name = await deps.ui.askName(home, validateName);
  if (name === undefined) return;

  if (!(await choice.rename(name))) {
    sessionChanged(deps, home.home);
    return;
  }

  const cleaned = cleanName(name);
  deps.ui.info(
    cleaned
      ? `Renamed ${home.home} to ${cleaned}.`
      : `Removed the name of ${home.home}.`,
  );
}

function sessionChanged(deps: ConnectionDeps, home: string) {
  deps.ui.warn(`The saved session for ${home} changed. Choose the home again.`);
}

async function removeHome(deps: ConnectionDeps, saved: Home & Session) {
  const { home } = saved;
  const forgotten = await deps.homes.forget(home, saved.refreshToken);
  if (!forgotten) {
    sessionChanged(deps, home);
    return;
  }
  deps.disconnect(home);
  try {
    await deps.clearPins(home);
  } catch {
    deps.ui.warn(
      `Could not clear pinned documents or saved watches for ${home} on this device.`,
    );
  }
  return forgotten;
}

export async function signOutHome(deps: ConnectionDeps, choice?: Choice) {
  choice ??= await choose(deps, "Sign out of Home Assistant");
  if (!choice) return;

  const saved = await choice.current();
  if (!saved) return sessionChanged(deps, choice.entry.home);
  if (!(await deps.confirmNetwork(saved.home))) return;
  const { current } = choice;
  await deps.depart(saved.home, "signOut", async () => {
    if (!(await current())) {
      sessionChanged(deps, saved.home);
      return;
    }

    // Revoke first: once forgotten, there is no token left to revoke with.
    let revoked = true;
    try {
      await deps.revoke(saved.home, saved);
    } catch {
      revoked = false;
    }

    if (!(await removeHome(deps, saved))) return;
    if (!revoked)
      deps.ui.warn(
        "Signed out locally. Revoke the session in your Home Assistant profile.",
      );
    deps.ui.info(`Signed out of ${saved.home}.`);
  });
}

export async function forgetHome(deps: ConnectionDeps, choice?: Choice) {
  choice ??= await choose(deps, "Forget a Home Assistant home");
  if (!choice) return;
  const saved = await choice.current();
  if (!saved) return sessionChanged(deps, choice.entry.home);
  await deps.depart(saved.home, "forget", async () => {
    if (!(await removeHome(deps, saved))) return;

    deps.ui.info(
      `Forgot ${saved.home} on this device. Its session stays valid until you revoke it in your Home Assistant profile.`,
    );
  });
}

export async function manageHomes(deps: ConnectionDeps) {
  const choice = await choose(deps, "Manage Home Assistant homes");
  if (!choice) return;

  const action = await deps.ui.pickAction(choice.entry);
  if (action === "rename") return renameHome(deps, choice);
  if (action === "signOut") return signOutHome(deps, choice);
  if (action === "forget") return forgetHome(deps, choice);
}
