import { t } from "../i18n.ts";
import type { Home } from "./home.ts";
import { homeName } from "./home-name.ts";

type ProblemCode =
  // Something answers there, and cannot show that it is this home.
  | "unproven"
  // One of the addresses of a home did not take the sign-in.
  | "not_accepted"
  // Another home lives at this address now.
  | "other_home"
  // It has the ID of this home, and does not remember the last connection.
  | "unsure_home"
  // Something between here and the home stops every connection.
  | "in_the_way"
  // Only a person who asks for it can connect to this home from here.
  | "by_hand";

// Its message is one of ours, so it can be shown as it is.
export class HomeProblem extends Error {
  readonly code: ProblemCode;
  constructor(code: ProblemCode, message: string) {
    super(message);
    this.code = code;
  }
}

// A saved home had another sign-in or other addresses by the time that this
// wanted to use or change it.
export function sessionChangedText(home: string) {
  return t(
    "The saved session for {0} changed. Choose the home again.",
    homeName(home),
  );
}

export const sessionChanged = (home: string) =>
  new HomeProblem("by_hand", sessionChangedText(home));

// The person chose to go on with another home, or another address of this one.
export class GoOnWith extends Error {
  readonly home: Home;
  constructor(home: Home) {
    super();
    this.home = home;
  }
}
