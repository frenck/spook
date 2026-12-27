import { type Memento, window } from "vscode";

import { homeName } from "../../connection/home-name.ts";
import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";

const acknowledgedKey = "spook.scenes.reloadAcknowledged";

// Saving a scene makes Home Assistant reload all of them. That is asked once
// per window: people stop reading a warning that comes before every scene.
export class SceneReloadWarning {
  private readonly globalState: Memento;
  private known: boolean;

  constructor(globalState: Memento) {
    this.globalState = globalState;
    this.known = false;
  }

  async confirm(remote: Remote) {
    if (this.known || this.globalState.get<boolean>(acknowledgedKey))
      return true;

    const choice = await window.showWarningMessage(
      t("Save this scene to {0}?", homeName(remote)),
      {
        modal: true,
        detail: t(
          "Home Assistant reloads scenes after saving. This clears temporary scenes created with scene.create. Saving does not activate the scene.",
        ),
      },
      { title: t("Save Scene"), id: "save" },
      { title: t("Save and Don’t Ask Again"), id: "remember" },
    );
    if (!choice) return false;

    this.known = true;
    // Failing to remember only means asking again in the next window.
    if (choice.id === "remember")
      void this.globalState
        .update(acknowledgedKey, true)
        .then(undefined, () => {});
    return true;
  }
}
