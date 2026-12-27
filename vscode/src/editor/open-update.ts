import * as vscode from "vscode";

import { browserHome } from "../connection/browser.ts";
import type { Remote } from "../connection/session.ts";
import { t } from "../i18n.ts";
import { messageOf } from "../protocol/values.ts";
import { type Feature, SpookTooOld, tooOldMessage } from "./too-old.ts";

const told = new WeakSet<Remote["client"]>();

// One message with a way to solve it is enough for a connection. After that,
// somebody who asks again still gets an answer, only a quieter one.
export async function tellTooOld(remote: Remote, feature: Feature) {
  const message = tooOldMessage(feature);
  if (told.has(remote.client)) {
    vscode.window.setStatusBarMessage("$(info) " + message, 6000);
    return;
  }
  told.add(remote.client);

  const choice = await vscode.window.showInformationMessage(
    message,
    t("Open Update"),
  );
  if (!choice) return;
  try {
    const base = await browserHome(remote.home);
    if (!base) return;
    const updates = vscode.Uri.parse(new URL("config/updates", base).href);
    if (await vscode.env.openExternal(updates)) return;
  } catch {
    // An address that does not work gets the same answer as no browser.
  }
  void vscode.window.showErrorMessage(
    t("Could not open Home Assistant in your browser."),
  );
}

export function showFailure(error: unknown, fallback: string) {
  if (error instanceof SpookTooOld)
    return void tellTooOld(error.remote, error.feature);
  void vscode.window.showErrorMessage(messageOf(error, fallback));
}
