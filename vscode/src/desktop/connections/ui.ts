import { ProgressLocation, type QuickPickItem, window } from "vscode";

import { manualAddress } from "../../connection/address.ts";
import { waysPast } from "../../connection/failure-notice.ts";
import { plainLAN } from "../../connection/home.ts";
import { homeName, homeNameAndAddress } from "../../connection/home-name.ts";
import { askHomeName } from "../../connection/rename-prompt.ts";
import { t } from "../../i18n.ts";
import { passAt } from "../pass.ts";
import { homeItem } from "../picker.ts";
import type { AddressAction, AddressChoice } from "./addresses.ts";
import type { Action, ConnectionUI } from "./manage.ts";

const actions: { label: string; detail: string; action: Action }[] = [
  {
    label: "$(edit) " + t("Rename in Spook…"),
    detail: t(
      "Change its name on this device only. Home Assistant keeps its own name.",
    ),
    action: "rename",
  },
  {
    label: "$(link) " + t("Addresses…"),
    detail: t("Choose where Spook looks for this home, and in which order."),
    action: "addresses",
  },
  {
    label: "$(sign-out) " + t("Sign out"),
    detail: t("Revoke the session in Home Assistant and forget it here."),
    action: "signOut",
  },
  {
    label: "$(trash) " + t("Forget on this device"),
    detail: t(
      "Remove the saved session here only. It stays valid in Home Assistant.",
    ),
    action: "forget",
  },
];

export const connectionUI: ConnectionUI = {
  async pickHome(homes, title) {
    const choice = await window.showQuickPick(homes.map(homeItem), {
      title,
      matchOnDescription: true,
    });
    return choice && homes.find((entry) => entry.home === choice.home);
  },
  async pickAction(home, addressable) {
    const choice = await window.showQuickPick(
      actions.filter(({ action }) => addressable || action !== "addresses"),
      {
        title: homeName(home),
        placeHolder:
          (home.addresses ?? [home.home]).join(", ") || t("no address"),
      },
    );
    return choice?.action;
  },
  async pickAddress(home, { addresses, now, suggested }) {
    const items: (QuickPickItem & { choice?: AddressChoice })[] = addresses.map(
      (address) => ({
        label: "$(globe) " + address,
        description: address === now ? t("connected now") : undefined,
        choice: { address },
      }),
    );
    for (const address of suggested)
      items.push({
        label: "$(lightbulb) " + t("Add {0}", address),
        detail: t(
          "Your home says that it is here as well. Spook sends nothing there until you add it.",
        ),
        choice: { address, add: true },
      });
    items.push({
      label: "$(add) " + t("Add an Address…"),
      choice: { add: true },
    });
    const picked = await window.showQuickPick(items, {
      title: t("Addresses of {0}", homeName(home)),
      placeHolder: t(
        "Spook uses the first one that answers. A new order counts next time.",
      ),
    });
    return picked?.choice;
  },
  async pickAddressAction(address, { connected, first, last }) {
    const plain = !address.startsWith("https:");
    const { certificate, headers } = passAt(address);
    const all: (QuickPickItem & { action: AddressAction; hidden: boolean })[] =
      [
        {
          label: "$(plug) " + t("Connect Through This Address"),
          action: "connect",
          hidden: connected,
        },
        {
          label: "$(arrow-up) " + t("Move Up"),
          action: "up",
          hidden: first,
        },
        {
          label: "$(arrow-down) " + t("Move Down"),
          action: "down",
          hidden: last,
        },
        {
          label: "$(shield) " + t("Client Certificate…"),
          description: certificate && t("added"),
          action: "certificate",
          hidden: plain,
        },
        {
          label: "$(key) " + t("Custom Headers…"),
          description: headers && Object.keys(headers).length ? t("added") : "",
          action: "headers",
          hidden: plain,
        },
        {
          label: "$(trash) " + t("Remove This Address"),
          action: "remove",
          hidden: false,
        },
      ];
    const picked = await window.showQuickPick(
      all.filter(({ hidden }) => !hidden),
      { title: address },
    );
    return picked?.action;
  },
  askAddress: () => manualAddress(),
  async confirmAddress(home, address) {
    const add = t("Add Address");
    const detail = [
      t(
        "Spook uses the sign-in of this home there. Add it only when you are sure that it is your home.",
      ),
    ];
    if (plainLAN(new URL(address)))
      detail.push(
        t(
          "This address has no HTTPS. Others on the network may be able to read what Spook and your home send to each other.",
        ),
      );
    const choice = await window.showWarningMessage(
      t("Use {0} for {1} as well?", address, homeNameAndAddress(home)),
      { modal: true, detail: detail.join("\n\n") },
      add,
    );
    return choice === add;
  },
  async confirmUnseen(address) {
    const add = t("Add Address");
    const choice = await window.showWarningMessage(
      t("Nobody answers at {0} now. Add it anyway?", address),
      {
        modal: true,
        detail: t(
          "Spook cannot look now whether this is your home. Check the address before you add it.",
        ),
      },
      add,
    );
    return choice === add;
  },
  async offerWayPast(message, past, getPast) {
    const choice = await window.showWarningMessage(
      message,
      ...waysPast(past, getPast),
    );
    return !!choice && choice.getPast();
  },
  looking: (address, work) =>
    Promise.resolve(
      window.withProgress(
        {
          location: ProgressLocation.Notification,
          title: t("Looking for your home at {0}", address),
        },
        work,
      ),
    ),
  askName: askHomeName,
  info(message) {
    void window.showInformationMessage(message);
  },
  warn(message) {
    void window.showWarningMessage(message);
  },
};
