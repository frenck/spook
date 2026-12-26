import { window } from "vscode";

import { t } from "../i18n.ts";
import type { Home } from "./home.ts";
import {
  cleanName,
  homeNameAndAddress,
  nameBesideAddress,
  sameNamed,
} from "./home-name.ts";
import { asking } from "./open-questions.ts";
import { nameProblem } from "./rename.ts";

export type RenameHost = {
  renameHome(home: string): Promise<void>;
  // Whether this is the first time that a saved home shares its name.
  tellSharedName(home: string, others: string[]): Promise<boolean>;
};

export function askHomeName(home: Home) {
  return window.showInputBox({
    title: t("Rename {0} in Spook", homeNameAndAddress(home)),
    prompt: t(
      "This changes the name on this device only, not in Home Assistant. Leave empty to use the name from Home Assistant.",
    ),
    value: cleanName(home.chosenName) || cleanName(home.name),
    validateInput: nameProblem,
  });
}

// Two homes with one name are easy to mix up. Saying so once is enough.
export async function offerRename(
  home: string,
  host: Partial<RenameHost>,
  current: () => boolean,
) {
  const others = sameNamed(home);
  if (!others.length || !host.renameHome) return;
  // Without a place to write it down, this would come back each time.
  const first = await host.tellSharedName?.(home, others).catch(() => false);
  if (!first || !current()) return;

  const rename = t("Rename in Spook…");
  const choice = await asking(
    window.showInformationMessage(
      t(
        "More than one of your homes is called {0}. Spook adds the address to tell them apart.",
        nameBesideAddress(home),
      ),
      rename,
    ),
  );
  if (choice === rename) await host.renameHome(home);
}
