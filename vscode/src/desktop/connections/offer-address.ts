import { window } from "vscode";

import { type Address, worksElsewhere } from "../../connection/home.ts";
import { homeName } from "../../connection/home-name.ts";
import { asking, isAsking } from "../../connection/open-questions.ts";
import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import { addressesOf, type SavedHome } from "../homes.ts";
import { addAddress } from "./addresses.ts";
import type { ConnectionDeps } from "./manage.ts";

// VS Code is done starting by then, and Spook with what it asks at once.
const quiet = 30_000;

const secure = (address: Address) => address.startsWith("https:");

// Who has one that works away from home needs no other. HTTPS goes first, as
// it needs nothing else. A home in a VPN is only there with that VPN on.
function addressForAway(saved: SavedHome, suggested: Address[]) {
  if (addressesOf(saved).some(worksElsewhere)) return;

  const usable = suggested.filter(worksElsewhere);
  return usable.find(secure) ?? usable[0];
}

// Somebody who only added the address at home finds out that Spook can do more
// when they are away, and that is too late. So they hear it once.
export function addressOffer(deps: ConnectionDeps) {
  const { homes } = deps;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function later(remote: Remote) {
    clearTimeout(timer);
    timer = setTimeout(() => {
      void offer(remote).catch(() => undefined);
    }, quiet);
    timer.unref();
  }

  async function offer(remote: Remote) {
    const { home } = remote;
    const current = () => deps.current() === remote;
    const saved = await homes.get(home);
    if (!saved || saved.offeredAddress || !current()) return;

    const address = addressForAway(saved, deps.suggestions(home));
    if (!address) return;
    // Then it is one home that is saved twice, and Spook asks about that.
    const others = await homes.list();
    if (others.some(({ addresses }) => addresses?.includes(address))) return;
    if (isAsking() || !window.state.focused) return later(remote);

    // Also written down for another window, before anything is on the screen.
    const first = await homes.offerAddress(home, saved.refreshToken);
    if (!first || !current()) return;

    const add = t("Add Address");
    const choice = await asking(
      window.showInformationMessage(
        t(
          "{0} can also be reached at {1}. Add it, and Spook connects from elsewhere too.",
          homeName(saved),
          new URL(address).host,
        ),
        add,
        t("Not Now"),
      ),
    );
    if (choice === add) await addSuggested(address, home);
  }

  // The same as choosing it under Addresses… for this home.
  async function addSuggested(address: Address, home: string) {
    const choices = await homes.choices();
    const choice = choices.find(({ entry }) => entry.home === home);
    if (choice) await addAddress(deps, choice, address);
  }

  return { later, dispose: () => clearTimeout(timer) };
}
