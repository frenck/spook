import { window } from "vscode";

import { t } from "../i18n.ts";
import { SetupRequired } from "../protocol/setup.ts";
import { errorCode } from "../protocol/values.ts";
import { connectionFailure } from "./diagnosis.ts";
import { type Address, type Home, studioHome } from "./home.ts";
import { whereIs } from "./home-name.ts";
import { asksSignIn, needsTelling } from "./reasons.ts";
import { offerSetup } from "./setup.ts";

// Spook is not there yet. Only a person who asked for the home hears about it.
export function notInstalled(error: unknown) {
  return (
    error instanceof SetupRequired &&
    (error.issue === "missing" || error.issue === "unconfigured")
  );
}

// Do not repeat what the status bar already says: most errors only tell that
// something went wrong that Try Again can fix.
export function worthTelling(error: Error) {
  return error instanceof SetupRequired
    ? !notInstalled(error)
    : needsTelling(errorCode(error));
}

// Why a home did not come back by itself. The person did not ask for it, so
// nothing waits for an answer, and it says nothing once this is no longer how
// it is.
export async function tellNotBack(
  error: Error,
  home: string,
  current: () => boolean,
  connect: () => unknown,
) {
  if (error instanceof SetupRequired) {
    if (current())
      void offerSetup(home, error.issue, current).then((retry) => {
        if (retry && current()) void connect();
      });
    return;
  }

  const message = await connectionFailure(error, whereIs(home));
  if (!current()) return;
  // Do not block startup or draft recovery on a notification.
  const action =
    home !== studioHome && asksSignIn(errorCode(error))
      ? t("Sign In")
      : t("Reconnect");
  void window.showWarningMessage(message, action).then((choice) => {
    if (choice && current()) void connect();
  });
}

// Why the home that the person asked for did not connect. Without a way to ask
// for another address, trying the same again is all there is.
export async function offerAnotherTry(
  message: string,
  home: Home,
  {
    askAddress,
    idle,
    again,
  }: {
    askAddress?: (home?: string) => PromiseLike<Address | undefined>;
    // Nothing else is connecting by now.
    idle: () => boolean;
    again: (home: Home) => unknown;
  },
) {
  const retry = { title: t("Try Again") };
  const change = { title: t("Change Address…") };
  const choice = await window.showErrorMessage(
    message,
    ...(!askAddress || home.home === studioHome ? [retry] : [retry, change]),
  );
  if (!choice || !idle()) return;
  if (choice !== change) return void again(home);

  const address = await askAddress?.(whereIs(home.home));
  if (address && idle()) again({ home: address, only: address });
}
