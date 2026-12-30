import type { Address, Home } from "../../connection/home.ts";
import { homeName, homeNameAndAddress } from "../../connection/home-name.ts";
import {
  HomeProblem,
  type Way,
  type WaysPast,
} from "../../connection/home-problem.ts";
import type { GetPast } from "../../connection/host.ts";
import { t } from "../../i18n.ts";
import { addressesOf } from "../homes.ts";
import type { Session } from "../oauth.ts";
import { type Choice, type ConnectionDeps, sessionChanged } from "./manage.ts";

export type AddressChoice =
  { address: Address; add?: false } | { address?: Address; add: true };
export type AddressAction = "connect" | "up" | "down" | "remove" | Way;

export type AddressUI = {
  pickAddress(
    home: Home,
    known: {
      addresses: readonly Address[];
      now?: Address;
      suggested: readonly Address[];
    },
  ): PromiseLike<AddressChoice | undefined>;
  pickAddressAction(
    address: Address,
    place: { connected: boolean; first: boolean; last: boolean },
  ): PromiseLike<AddressAction | undefined>;
  askAddress(): PromiseLike<Address | undefined>;
  confirmAddress(home: Home, address: Address): PromiseLike<boolean>;
  confirmUnseen(address: Address): PromiseLike<boolean>;
  // Says whether there is something new to try.
  offerWayPast(
    message: string,
    past: WaysPast,
    getPast: GetPast,
  ): Promise<boolean>;
  looking(address: Address, work: () => Promise<void>): Promise<void>;
};

// Every change shows the list again, as an order is seldom right in one go.
export async function manageAddresses(deps: ConnectionDeps, choice: Choice) {
  for (;;) {
    const saved = await choice.current();
    if (!saved) return sessionChanged(deps, choice.entry.home);

    const addresses = addressesOf(saved);
    const remote = deps.current();
    const now = remote?.home === saved.home ? remote.address : undefined;
    const picked = await deps.ui.pickAddress(saved, {
      addresses,
      now,
      suggested: deps
        .suggestions(saved.home)
        .filter((address) => !addresses.includes(address)),
    });
    if (!picked) return;
    if (picked.add) {
      await addAddress(deps, choice, picked.address);
      continue;
    }

    const { address } = picked;
    const index = addresses.indexOf(address);
    const action = await deps.ui.pickAddressAction(address, {
      connected: address === now,
      first: index === 0,
      last: index === addresses.length - 1,
    });
    if (action === "connect") {
      await deps.connect({ home: saved.home, only: address });
      return;
    }
    if (action === "remove") {
      if (await removeAddress(deps, choice, address)) return;
      continue;
    }
    if (action === "certificate" || action === "headers") {
      await deps.getPast(action, address);
      continue;
    }
    if (!action) continue;

    const moved = await deps.homes.moveAddress(
      saved.home,
      saved.refreshToken,
      address,
      action === "up" ? -1 : 1,
    );
    if (!moved) return sessionChanged(deps, saved.home);
  }
}

export async function addAddress(
  deps: ConnectionDeps,
  choice: Choice,
  suggested?: Address,
) {
  const { homes, ui } = deps;
  const address = suggested ?? (await ui.askAddress());
  if (!address) return;

  const owner = (await homes.list()).find(({ addresses }) =>
    addresses?.includes(address),
  );
  if (owner) {
    ui.info(
      owner.home === choice.entry.home
        ? t("{0} already has this address.", homeName(owner))
        : t(
            "This is the address of {0}. Connect to that home, and Spook asks whether to use one home when they are the same.",
            homeNameAndAddress(owner),
          ),
    );
    return;
  }
  // Nothing goes to an address before the person said that it is their home.
  if (!(await ui.confirmAddress(choice.entry, address))) return;
  const session = await choice.current();
  if (!session) return sessionChanged(deps, choice.entry.home);

  const proven = await provesItself(deps, address, session);
  if (proven === undefined) return;

  const { home, refreshToken } = session;
  if (!(await homes.addAddress(home, refreshToken, address, { proven })))
    sessionChanged(deps, home);
}

// Whether it is the home, or nothing when the address should not be added.
async function provesItself(
  deps: ConnectionDeps,
  address: Address,
  session: Session,
): Promise<boolean | undefined> {
  const { ui } = deps;
  try {
    await ui.looking(address, () => deps.prove(address, session));
    return true;
  } catch (error) {
    if (error instanceof HomeProblem) {
      const { message, past } = error;
      if (!past) return void ui.warn(message);
      return (await ui.offerWayPast(message, past, deps.getPast))
        ? provesItself(deps, address, session)
        : undefined;
    }
    // A home that is not there now can still be right: away is not wrong.
    return (await ui.confirmUnseen(address)) ? false : undefined;
  }
}

// Returns whether there is nothing left to manage for now.
async function removeAddress(
  deps: ConnectionDeps,
  choice: Choice,
  address: Address,
) {
  const { homes, ui } = deps;
  const saved = await choice.current();
  if (!saved) {
    sessionChanged(deps, choice.entry.home);
    return true;
  }
  const { home, refreshToken } = saved;
  if (addressesOf(saved).length === 1) {
    ui.info(
      t(
        "This is the only address of {0}. To let go of the home, choose Forget on this device.",
        homeName(saved),
      ),
    );
    return false;
  }

  // When this window uses it, the home first has to be there at another one.
  // Until then the address stays: with only one left, the person would not
  // notice that a copy of the home answers there.
  const remote = deps.current();
  const used = remote?.home === home && remote.address === address;
  if (used) {
    const next = await deps.connect({ home, except: [address] });
    if (!next || next.address === address) {
      ui.warn(
        t(
          "{0} does not answer at another address now, so {1} stays. Remove it once Spook can connect through another one.",
          homeName(saved),
          address,
        ),
      );
      return true;
    }
  }

  if (!(await homes.removeAddress(home, refreshToken, address))) {
    sessionChanged(deps, home);
    return true;
  }
  return used;
}
