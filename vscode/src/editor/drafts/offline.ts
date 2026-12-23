import { commands, window } from "vscode";
import type { Away } from "../../connection/away.ts";
import { displayName, homeHost } from "../../connection/home.ts";
import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import { showFailure } from "../open-update.ts";
import type { Draft } from "./draft.ts";

// Saving without a connection is not a mistake. The draft is kept, and stays
// one until somebody saves it again with the home there.
export function offlineSaves(
  current: () => Remote | undefined,
  away: () => Away | undefined,
  connect: (home: string) => Promise<unknown>,
) {
  function sentence({ home }: Draft) {
    const lost = away();
    const name = lost?.home === home ? lost.name : undefined;
    return t(
      "Kept as a draft. {0} is not connected.",
      displayName(name, homeHost(home)),
    );
  }

  return {
    kept(draft: Draft) {
      window.setStatusBarMessage(sentence(draft), 6000);
    },
    // Only for a button. A shortcut is pressed too often to answer every time.
    async offer(draft: Draft) {
      if (current()?.home === draft.home || !draft.snapshot) return;
      const action = { title: t("Connect") };
      if (!(await window.showInformationMessage(sentence(draft), action)))
        return;
      if (current()?.home === draft.home) return;
      try {
        if (away()?.home === draft.home)
          await commands.executeCommand("spook.tryAgain");
        else await connect(draft.home);
      } catch (error) {
        showFailure(
          error,
          t("Could not connect. Check the Home Assistant address and network."),
        );
      }
    },
  };
}
