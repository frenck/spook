import type { Address, Home } from "../../connection/home.ts";
import { homeName } from "../../connection/home-name.ts";
import { sessionChangedText } from "../../connection/home-problem.ts";
import type { GetPast } from "../../connection/host.ts";
import { chosenName, renamedNotice } from "../../connection/rename.ts";
import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import type { Homes, SavedHome } from "../homes.ts";
import type { Session } from "../oauth.ts";
import { watchedLogin } from "../session-watch.ts";
import type { NetworkConsent } from "../sign-in/revoke.ts";
import { type AddressUI, manageAddresses } from "./addresses.ts";

// What the person can do with a home, and it is not the same:
// - sign out: revoke the session in Home Assistant, then forget it here;
// - forget: drop it from this device only, the session stays valid in
//   Home Assistant until the person revokes it there;
// - rename: keep everything, change what Spook calls it on this device;
// - addresses: keep everything, change where Spook looks for it.
// None of them touch drafts, those live under their own keys.

export type Action = "rename" | "addresses" | "signOut" | "forget";

export type ConnectionUI = {
  pickHome(homes: Home[], title: string): PromiseLike<Home | undefined>;
  pickAction(home: Home, addressable: boolean): PromiseLike<Action | undefined>;
  askName(home: Home): PromiseLike<string | undefined>;
  info(message: string): void;
  warn(message: string): void;
} & AddressUI;

export type ConnectionDeps = {
  homes: Pick<
    Homes,
    | "choices"
    | "forget"
    | "get"
    | "list"
    | "addAddress"
    | "removeAddress"
    | "moveAddress"
    | "offerAddress"
  >;
  ui: ConnectionUI;
  revoke(saved: SavedHome, plainHTTP?: Address): Promise<void>;
  confirmNetwork(home: string): Promise<NetworkConsent | undefined>;
  depart(
    home: string,
    action: "signOut" | "forget",
    leave: () => Promise<void>,
  ): Promise<void>;
  // Closes the live connection, if any, to a home that is no longer remembered.
  disconnect(home: string): void;
  clearPins(home: string): Promise<void>;
  // Says it by itself when it could not.
  forgetVersions(home: string): Promise<void>;
  // The connection of this window, and a way to get another one.
  current(): Remote | undefined;
  connect(home: Home): Promise<Remote | undefined>;
  // Where the home itself says that it can be reached.
  suggestions(home: string): Address[];
  // Fails when this is not the home of the sign-in, or nothing answers.
  prove(address: Address, session: Session): Promise<void>;
  getPast: GetPast;
};

export type Choice = Awaited<ReturnType<Homes["choices"]>>[number];

async function choose(deps: ConnectionDeps, title: string) {
  const list = await deps.homes.choices();
  if (!list.length) {
    deps.ui.info(t("No Home Assistant homes are remembered on this device."));
    return;
  }
  const selected = await deps.ui.pickHome(
    list.map(({ entry }) => entry),
    title,
  );
  return list.find(({ entry }) => entry.home === selected?.home);
}

// The home can be gone again by the time the person answers.
export async function renameSavedHome(deps: ConnectionDeps, home: string) {
  const choice = (await deps.homes.choices()).find(
    ({ entry }) => entry.home === home,
  );
  if (choice) await renameHome(deps, choice);
  else sessionChanged(deps, home);
}

export async function renameHome(deps: ConnectionDeps, choice?: Choice) {
  choice ??= await choose(deps, "Rename a Home Assistant home");
  if (!choice) return;

  const { entry: home } = choice;
  const name = await deps.ui.askName(home);
  if (name === undefined) return;

  if (!(await choice.rename(chosenName(name, home)))) {
    sessionChanged(deps, home.home);
    return;
  }

  deps.ui.info(renamedNotice(name, home));
}

export function sessionChanged(deps: ConnectionDeps, home: string) {
  deps.ui.warn(sessionChangedText(home));
}

async function removeHome(deps: ConnectionDeps, saved: SavedHome) {
  const { home } = saved;
  const name = homeName(saved);
  const forgotten = await deps.homes.forget(home, saved.refreshToken);
  if (!forgotten) {
    sessionChanged(deps, home);
    return;
  }
  // Revoking ends the connection, which starts reconnecting. Stop that too.
  // This leaves a connection to any other address alone.
  deps.disconnect(home);
  await deps.forgetVersions(home);
  try {
    await deps.clearPins(home);
  } catch {
    deps.ui.warn(
      t(
        "Could not clear pinned items or saved watches for {0} on this device.",
        name,
      ),
    );
  }
  return forgotten;
}

export function signOutForRemote(deps: ConnectionDeps, remote: Remote) {
  const current = watchedLogin(remote);
  if (!current) return;
  const entry = { home: remote.home, name: remote.name };
  return (active: () => boolean) =>
    signOutHome(deps, { entry, current }, active);
}

export async function signOutHome(
  deps: ConnectionDeps,
  choice?: Pick<Choice, "entry" | "current">,
  active: () => boolean = () => true,
) {
  choice ??= await choose(deps, "Sign out of Home Assistant");
  if (!choice) return;

  const saved = await choice.current();
  if (!active()) return;
  if (!saved) return sessionChanged(deps, choice.entry.home);
  const consent = await deps.confirmNetwork(saved.home);
  if (!consent || !active()) return;
  const { current } = choice;
  // Without its sign-in, a home soon has no name here any more.
  const name = homeName(saved);
  await deps.depart(saved.home, "signOut", async () => {
    const verified = await current();
    if (!active()) return;
    if (!verified) return sessionChanged(deps, saved.home);

    // Revoke first: once forgotten, there is no token left to revoke with.
    let revoked = true;
    try {
      await deps.revoke(verified, consent.plainHTTP);
    } catch {
      revoked = false;
    }

    // Finish removing the revoked login even if another home was selected
    // in flight.
    if (!(await removeHome(deps, saved))) return;
    if (revoked) deps.ui.info(t("Signed out of {0}.", name));
    else
      deps.ui.warn(
        t(
          "Signed out locally. Revoke the session in your Home Assistant profile.",
        ),
      );
  });
}

export async function forgetHome(deps: ConnectionDeps, choice?: Choice) {
  choice ??= await choose(deps, "Forget a Home Assistant home");
  if (!choice) return;
  const saved = await choice.current();
  if (!saved) return sessionChanged(deps, choice.entry.home);
  const name = homeName(saved);
  await deps.depart(saved.home, "forget", async () => {
    if (!(await removeHome(deps, saved))) return;

    deps.ui.info(
      t(
        "Forgot {0} on this device. Its session stays valid until you revoke it in your Home Assistant profile.",
        name,
      ),
    );
  });
}

export async function manageHomes(deps: ConnectionDeps) {
  const choice = await choose(deps, "Manage Home Assistant homes");
  if (!choice) return;

  const action = await deps.ui.pickAction(choice.entry, choice.addressable);
  if (action === "rename") return renameHome(deps, choice);
  if (action === "addresses") return manageAddresses(deps, choice);
  if (action === "signOut") return signOutHome(deps, choice);
  if (action === "forget") return forgetHome(deps, choice);
}
