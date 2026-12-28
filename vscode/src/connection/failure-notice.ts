import { window } from "vscode";

import { t } from "../i18n.ts";
import { isStepThere, SetupRequired } from "../protocol/setup.ts";
import { errorCode } from "../protocol/values.ts";
import { connectionFailure } from "./diagnosis.ts";
import { type Address, type Home, studioHome } from "./home.ts";
import { whereIs } from "./home-name.ts";
import { HomeProblem, type WaysPast } from "./home-problem.ts";
import type { GetPast } from "./host.ts";
import { asksSignIn, needsTelling } from "./reasons.ts";
import { offerSetup } from "./setup.ts";

// Spook is not there yet, or is from before the editor. Only a person who asked
// for the home hears about it. The status bar says it to everybody.
export function notThereYet(error: unknown) {
  return error instanceof SetupRequired && isStepThere(error.issue);
}

// Do not repeat what the status bar already says: most errors only tell that
// something went wrong that Try Again can fix.
export function worthTelling(error: Error) {
  return error instanceof SetupRequired
    ? !notThereYet(error)
    : needsTelling(errorCode(error));
}

// A button for everything that can get Spook past what is in front of a home.
export function waysPast(past?: WaysPast, getPast?: GetPast) {
  if (!past || !getPast) return [];
  const titles = {
    certificate: t("Client Certificate…"),
    headers: t("Custom Headers…"),
  };
  return past.ways.map((way) => ({
    title: titles[way],
    getPast: () => getPast(way, past.address),
  }));
}

// Why a home did not come back by itself. The person did not ask for it, so
// nothing waits for an answer, and it says nothing once this is no longer how
// it is.
export async function tellNotBack(
  error: Error,
  home: string,
  current: () => boolean,
  connect: () => unknown,
  getPast?: GetPast,
) {
  if (error instanceof SetupRequired) {
    if (current())
      void offerSetup(home, error.issue, current).then((next) => {
        if (next === "retry" && current()) void connect();
      });
    return;
  }

  const message = await connectionFailure(error, whereIs(home));
  if (!current()) return;
  // Do not block startup or draft recovery on a notification.
  const again =
    home !== studioHome && asksSignIn(errorCode(error))
      ? t("Sign In")
      : t("Reconnect");
  const past = error instanceof HomeProblem ? error.past : undefined;
  const way = waysPast(past, getPast).at(0);
  void window
    .showWarningMessage(message, way?.title ?? again)
    .then(async (choice) => {
      if (!choice || !current()) return;
      if (way && !(await way.getPast())) return;
      if (current()) void connect();
    });
}

// Why the home that the person asked for did not connect. Without a way to ask
// for another address, trying the same again is all there is.
export async function offerAnotherTry(
  message: string,
  home: Home,
  {
    askAddress,
    past,
    getPast,
    idle,
    again,
  }: {
    askAddress?: (home?: string) => PromiseLike<Address | undefined>;
    past?: WaysPast;
    getPast?: GetPast;
    // Nothing else is connecting by now.
    idle: () => boolean;
    again: (home: Home) => unknown;
  },
) {
  const retry = { title: t("Try Again") };
  const change = { title: t("Change Address…") };
  const ways = waysPast(past, getPast);
  const choice = await window.showErrorMessage(
    message,
    retry,
    ...ways,
    ...(!askAddress || home.home === studioHome ? [] : [change]),
  );
  if (!choice || !idle()) return;
  const way = ways.find((item) => item === choice);
  if (way) {
    if ((await way.getPast()) && idle()) again(home);
    return;
  }
  if (choice !== change) return void again(home);

  const address = await askAddress?.(whereIs(home.home));
  if (address && idle()) again({ home: address, only: address });
}
