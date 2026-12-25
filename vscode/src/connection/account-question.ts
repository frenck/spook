import { window } from "vscode";

import { t } from "../i18n.ts";
import { studioHome } from "./home.ts";
import { whereIs } from "./home-name.ts";

// Whether this workspace can go on with this account. With `legacy`, it has
// drafts from before Spook kept whose they are.
export async function askAccount(home: string, name: string, legacy: boolean) {
  const choice = legacy ? t("Use This Account") : t("Switch Account");
  return (
    (await window.showWarningMessage(
      legacy
        ? t("Use this account with existing local drafts?")
        : t("Switch the Home Assistant account for this workspace?"),
      {
        modal: true,
        detail: [
          home === studioHome ? "Studio Code Server" : whereIs(home),
          name,
          legacy
            ? t(
                "These drafts were created before Spook recorded their account. Continue only if they belong to this account. Live checks can send draft content to Home Assistant.",
              )
            : t("This workspace will use the new account for this home."),
        ].join("\n\n"),
      },
      choice,
    )) === choice
  );
}
