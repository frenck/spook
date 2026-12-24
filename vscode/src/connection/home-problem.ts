import type { Home } from "./home.ts";

export type ProblemCode =
  // Something answers there, and cannot show that it is this home.
  | "unproven"
  // One of the addresses of a home did not take the sign-in.
  | "not_accepted"
  // Another home lives at this address now.
  | "other_home"
  // It has the ID of this home, and does not remember the last connection.
  | "unsure_home"
  // Only somebody who asks for it can connect to this home from here.
  | "by_hand";

// Its message is one of ours, so it can be shown as it is.
export class HomeProblem extends Error {
  readonly code: ProblemCode;
  constructor(code: ProblemCode, message: string) {
    super(message);
    this.code = code;
  }
}

// Somebody chose to go on with another home, or another address of this one.
export class GoOnWith extends Error {
  readonly home: Home;
  constructor(home: Home) {
    super();
    this.home = home;
  }
}
