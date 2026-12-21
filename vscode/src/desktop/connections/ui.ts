import { t } from "../../i18n.ts";
import { window } from "vscode";
import { homeItem } from "../picker.ts";
import { homeLabel, type Action, type ConnectionUI } from "./manage.ts";

const actions: { label: string; detail: string; action: Action }[] = [
  {
    label: "$(edit) " + t("Rename…"),
    detail: t("Change the name Spook shows for this home."),
    action: "rename",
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
  async pickAction(home) {
    const choice = await window.showQuickPick(actions, {
      title: homeLabel(home),
      placeHolder: home.home,
    });
    return choice?.action;
  },
  askName(home, validate) {
    return window.showInputBox({
      title: t("Rename {0}", home.home),
      prompt: t("Leave empty to show the address."),
      value: home.name ?? "",
      validateInput: validate,
    });
  },
  info(message) {
    void window.showInformationMessage(message);
  },
  warn(message) {
    void window.showWarningMessage(message);
  },
};
