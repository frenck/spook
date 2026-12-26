import { window } from "vscode";

import { homeName } from "../../../connection/home-name.ts";
import type { Remote } from "../../../connection/session.ts";
import { t } from "../../../i18n.ts";

// Say it when a search ends because its home went away. Silence would read as
// "nothing found".
export function connectionLost(remote: Remote) {
  void window.showInformationMessage(
    t("Spook stopped looking: {0} is no longer connected.", homeName(remote)),
  );
}
