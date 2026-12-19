export type ProblemCode =
  | "unavailable"
  | "unsuitable_callback"
  | "unreachable"
  | "rejected"
  | "denied"
  | "timeout";

// Something went wrong with browser sign-in. The message is written for the
// person signing in, so it is safe to show as is.
export class SignInProblem extends Error {
  readonly code: ProblemCode;

  constructor(code: ProblemCode, message: string) {
    super(message);
    this.code = code;
  }
}

// The person cancelled, or a newer sign-in replaced this one. Not a failure.
export class Cancelled extends Error {
  constructor() {
    super("Sign-in cancelled");
  }
}
