import { window } from "vscode";

import { type Address, plainLAN } from "../connection/home.ts";
import { t } from "../i18n.ts";

export type NetworkChoice = "no" | "once" | "always";

// Plain HTTP stays on the network, but everybody on it can read along. Only
// signing in can remember the answer, as it is kept with the sign-in.
export async function confirmPlainHTTP(
  address: Address,
  canRemember: boolean,
): Promise<NetworkChoice> {
  if (!plainLAN(new URL(address))) return "once";

  const once = { title: t("Connect") };
  const always = { title: t("Connect and Remember for This Home") };
  const detail = [
    t(
      "Only continue on a trusted network. Others on the network may be able to read your credentials. Use HTTPS when available.",
    ),
  ];
  if (canRemember)
    detail.push(
      t(
        "When you let Spook remember this, it connects to this home without asking, also when VS Code starts. Others on the network may read the sign-in, and another network can have a home with the same name. Signing out or forgetting the home forgets this choice.",
      ),
    );

  const choice = await window.showWarningMessage(
    t("Connect to {0} over unencrypted HTTP?", address),
    { modal: true, detail: detail.join("\n\n") },
    ...(canRemember ? [once, always] : [once]),
  );
  if (choice === always) return "always";
  return choice ? "once" : "no";
}
