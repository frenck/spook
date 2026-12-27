import { ProgressLocation, window } from "vscode";

import { t } from "../i18n.ts";

// Only for something that somebody selected and is now waiting for. Work in
// the background never shows progress. Most answers come well before this.
const patience = 3000;

export function takingItsTime<T>(work: Promise<T>) {
  const timer = setTimeout(() => {
    void window.withProgress(
      {
        location: ProgressLocation.Window,
        title: t("Your home is taking its time"),
      },
      () => work.catch(() => undefined),
    );
  }, patience);
  return work.finally(() => clearTimeout(timer));
}
