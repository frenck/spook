import { commands, window } from "vscode";

import type { Address } from "../connection/home.ts";
import {
  homeName,
  homeNameAndAddress,
  nameBesideAddress,
} from "../connection/home-name.ts";
import { t } from "../i18n.ts";

// What Spook asks when it cannot be sure which home answers. Every one of these
// stops the connection until the person chooses, and closing it changes
// nothing.

async function ask<T extends string>(
  message: string,
  detail: string[],
  buttons: Partial<Record<T, string>>,
): Promise<T | undefined> {
  const items = (Object.entries(buttons) as [T, string][]).map(
    ([answer, title]) => ({ title, answer }),
  );
  const choice = await window.showWarningMessage(
    message,
    { modal: true, detail: detail.filter(Boolean).join("\n\n") },
    ...items,
  );
  return choice?.answer;
}

export function askUnproven(message: string) {
  return ask<"signIn">(
    message,
    [
      t(
        "A sign-in ends after 90 days without use, when somebody removes it in Home Assistant, or when your account is no administrator any more. A restored backup may not have it either.",
      ),
      t(
        "There is nothing wrong with your password. When Home Assistant is still starting, wait a minute and try again.",
      ),
      t(
        "Sign in again only when you are sure that this is your home. Your browser then sends your password to this address.",
      ),
    ],
    { signIn: t("Sign In Again") },
  );
}

export function askNotAccepted(message: string) {
  return ask<"signIn">(
    message,
    [
      t(
        "Sign in again when this is still the address of your home. Your drafts and earlier versions stay.",
      ),
    ],
    { signIn: t("Sign In Again") },
  );
}

export function askUnsure(
  home: string,
  address: Address,
  // The only address of a home cannot be removed.
  removable: boolean,
) {
  return ask<"connect" | "remove">(
    t(
      "The home at {0} does not remember your last connection to {1}.",
      address,
      homeName(home),
    ),
    [
      t(
        "It says that it is this home. It can be a copy of your home, or your home after somebody restored a backup.",
      ),
      t(
        "After a restored backup, connect. When it is a copy, do not: what you save would go to the copy.",
      ),
    ],
    {
      connect: t("Connect"),
      ...(removable && { remove: t("Remove This Address") }),
    },
  );
}

export function askOther(message: string, home: string) {
  return ask<"remove">(
    message,
    [
      t(
        "Remove the address from {0}, and Spook goes on with its other addresses. To use the other home, connect to its address afterwards.",
        homeName(home),
      ),
    ],
    { remove: t("Remove This Address") },
  );
}

// The home had only this address, so there is no other one to go on with.
export function askAnother(message: string, home: string) {
  return ask<"signIn">(
    message,
    [
      t(
        "Sign in again to use the home that is there now. Spook saves it next to {0}, which keeps its drafts, earlier versions and pinned items.",
        homeName(home),
      ),
      t(
        "It can be your own home as well: a repair in Home Assistant can give it a new ID.",
      ),
    ],
    { signIn: t("Sign In Again") },
  );
}

type Meeting = {
  // The home that is saved here already.
  home: string;
  // Where the same home answers as well.
  address: string;
  // Both answered, and are one running home.
  certain: boolean;
  // Only for two homes that both have something on this device.
  notes?: string[];
};

export function askJoin({ home, address, certain, notes = [] }: Meeting) {
  return ask<"join" | "apart">(
    t(
      "{0} is the same home as {1}. Use both addresses for one home?",
      address,
      homeNameAndAddress(home),
    ),
    [
      certain
        ? ""
        : t(
            "Spook could not reach the other address to compare them. A copy of your home, or a backup restored on another machine, says the same. Keep them apart when both can be running.",
          ),
      t(
        "Spook then uses the address that answers, and one sign-in for both. Drafts, earlier versions and pinned items are shared.",
      ),
      ...notes,
      t(
        "You cannot split them again. You can remove an address later, but what was joined stays together.",
      ),
    ],
    { join: t("Use One Home"), apart: t("Keep Apart") },
  );
}

export function tellTwoRunning(home: string, address: string) {
  void window.showInformationMessage(
    t(
      "{0} and {1} say that they are the same home, but both are running. One is a copy of the other, so Spook keeps them apart.",
      nameBesideAddress(home),
      address,
    ),
  );
}

// The person did not choose this, so say what happened to the home that was
// there.
export function tellMadeRoom(home: string, address: Address) {
  const manage = t("Manage Homes…");
  void window
    .showInformationMessage(
      t(
        "Another home answers at {0} now, so {1} has no address any more. Its drafts, earlier versions and pinned items stay with it. When it moved, add its new address. When you set it up again, forget the old one.",
        address,
        nameBesideAddress(home),
      ),
      manage,
    )
    .then((choice) => {
      if (choice) void commands.executeCommand("spook.manageHomes");
    });
}
