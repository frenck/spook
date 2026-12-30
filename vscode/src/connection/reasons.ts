import type { Reason } from "../log.ts";

// What it means that a connection ended, or never came, for this reason.
type Meaning = {
  // The home is down or still starting, so this can pass by itself.
  passes?: true;
  // Trying again alone does not fix this, so the person has to hear about it.
  tell?: true;
  // Signing in again does fix it.
  asksSignIn?: true;
  // Nothing of the home stays on the screen. Everything else is a drop, and
  // may come back.
  goodbye?: true;
  // The home itself no longer takes the sign-in.
  endsSignIn?: true;
};

const meanings: Partial<Record<Reason, Meaning>> = {
  disconnected: { passes: true },
  timeout: { passes: true },
  // Home Assistant answers before Spook does.
  unproven: { passes: true },

  client_too_old: { tell: true },
  server_too_old: { tell: true },
  home_assistant_too_old: { tell: true },
  other_home: { tell: true },
  unsure_home: { tell: true },
  not_accepted: { tell: true, asksSignIn: true },
  expired_certificate: { tell: true },
  // A setting of the home. Trying again or signing in again changes nothing.
  vscode_access_nowhere: { tell: true },
  vscode_access_home_network: { tell: true },

  // A saved sign-in that is refused, changed or removed is a goodbye, just like
  // signing out. Closing a connection does not end the sign-in, and another
  // account is told apart by who it is.
  closed: { goodbye: true },
  account_cancelled: { goodbye: true },
  account_changed: { goodbye: true, tell: true },
  unauthorized: { goodbye: true, tell: true, endsSignIn: true },
  auth_invalid: {
    goodbye: true,
    tell: true,
    asksSignIn: true,
    endsSignIn: true,
  },
};

const means = (what: keyof Meaning) => (reason: unknown) =>
  typeof reason === "string" && !!meanings[reason as Reason]?.[what];

export const passes = means("passes");
export const needsTelling = means("tell");
export const asksSignIn = means("asksSignIn");
export const saysGoodbye = means("goodbye");
export const endsSignIn = means("endsSignIn");

// The home takes VS Code from its own network, and this address goes around
// that. At home, the local address still works.
export function wantsAnotherAddress(reason: unknown) {
  return reason === "vscode_access_home_network";
}

// While connecting, that can also be another home that has the address now. An
// open connection is always with the home itself.
export function mayBeAnotherHome(reason: unknown) {
  return reason === "auth_invalid";
}
