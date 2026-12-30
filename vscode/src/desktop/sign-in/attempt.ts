import type { Address } from "../../connection/home.ts";
import type { HomeIdentity } from "../homes.ts";
import type { Session } from "../oauth.ts";
import type { NetworkChoice } from "../plain-http.ts";

// What the person answered, and what the home said, for one way to a home.
// Going on with the same home at the same address does not ask the same again.
export type SignInAttempt = {
  http: Map<Address, NetworkChoice>;
  told?: HomeIdentity;
  // A new sign-in, until it is saved. Without an owner it gets revoked.
  login?: Session;
  // The only address of the home did not take its sign-in any more.
  refused?: boolean;
  // Another home lives here now, so the person signs in to that one.
  another?: Address;
  // The addresses that do not count, also when this goes on elsewhere.
  except?: readonly Address[];
};

// One attempt lives as long as the signal that can stop it.
export class SignInAttempts {
  private readonly attempts: WeakMap<AbortSignal, SignInAttempt>;

  constructor() {
    this.attempts = new WeakMap();
  }

  of(signal: AbortSignal) {
    const attempt: SignInAttempt = this.attempts.get(signal) ?? {
      http: new Map(),
    };
    this.attempts.set(signal, attempt);
    return attempt;
  }
}
