import { commands, window } from "vscode";

import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import { showFailure } from "../open-update.ts";
import type { FileItem, Item } from "./looking.ts";

export function byHand(name: string) {
  return t(
    "{0} was not run: it is written by hand in a YAML file. Run it from that file, in the folder of your configuration.",
    name,
  );
}

function reason(because: string, name: string, inFile: boolean) {
  if (inFile)
    switch (because) {
      case "not_saved":
        return t(
          "{0} was not run: Home Assistant has not loaded it. Reload it in Home Assistant first.",
          name,
        );
      case "invalid":
      case "invalid_no_reason":
        return t(
          "{0} was not run: Home Assistant could not load it. Check it, and reload it there.",
          name,
        );
    }

  switch (because) {
    case "not_saved":
      return t(
        "{0} was not run: Home Assistant does not have it any more.",
        name,
      );
    case "not_managed":
      return byHand(name);
    case "not_loaded":
      return t(
        "{0} was not run: Home Assistant has another version loaded than the one that is saved. Reload it in Home Assistant, or save it again.",
        name,
      );
    case "invalid":
    case "invalid_no_reason":
      return t("{0} was not run: the saved version is not valid.", name);
    case "saved_unreadable":
      return t("{0} was not run: the saved version could not be read.", name);
    case "needs_fields":
      return t("{0} was not run: it has fields that need a value.", name);
    case "too_slow":
      return t("{0} was not run: Home Assistant is too busy right now.", name);
    default:
      return t("{0} was not run.", name);
  }
}

// A message can stay in sight for a long time. Nothing waits for it: the same
// item can be run again in the meantime.
export function offer(
  shown: Thenable<string | undefined>,
  button: string,
  act: () => Thenable<unknown>,
) {
  void (async () => {
    try {
      if ((await shown) === button) await act();
    } catch (error) {
      showFailure(error, t("Could not load the runs."));
    }
  })();
}

export function openInHomeAssistant(remote: Remote, item: Item) {
  return commands.executeCommand("spook.openInHomeAssistant", {
    remote,
    ref: item.ref,
    savedKey: item.key,
  });
}

// Nothing ran, and why. Always sure of that.
export function refuse(
  remote: Remote,
  item: Item | FileItem,
  name: string,
  because: string,
) {
  const inFile = "config" in item;
  const text = reason(because, name, inFile);
  // Its editor in Home Assistant only opens what is saved there.
  if (because !== "needs_fields" || inFile) {
    void window.showWarningMessage(text);
    return;
  }

  const open = t("Open in Home Assistant");
  offer(window.showWarningMessage(text, open), open, () =>
    openInHomeAssistant(remote, item),
  );
}
