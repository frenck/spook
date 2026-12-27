import type { Address } from "../../connection/home.ts";
import { homeName } from "../../connection/home-name.ts";
import { HomeProblem } from "../../connection/home-problem.ts";
import { t } from "../../i18n.ts";
import { CodedError } from "../../protocol/values.ts";

export function notAccepted(home: string, address: Address) {
  return new HomeProblem(
    "not_accepted",
    t(
      "{0} did not accept the sign-in of {1}. The sign-in ended, or this is the address of another home now.",
      address,
      homeName(home),
    ),
  );
}

export const otherHome = (home: string, address: Address) =>
  new HomeProblem(
    "other_home",
    t(
      "{0} is the address of another home now, not of {1}.",
      address,
      homeName(home),
    ),
  );

// The person was asked, and chose not to go on. There is nothing to tell.
export const cancelled = () => new CodedError("account_cancelled", "Cancelled");

export const noAddress = (home: string) =>
  new HomeProblem(
    "by_hand",
    t(
      "{0} has no address any more. Add one in Manage Saved Homes.",
      homeName(home),
    ),
  );

export const notSaved = () =>
  new HomeProblem(
    "by_hand",
    t(
      "This home is not saved on this device any more. Connect to it by its address.",
    ),
  );
