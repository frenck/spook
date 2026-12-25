import { momentText, t } from "../i18n.ts";
import { homeName } from "./home-name.ts";

// A home that dropped without a goodbye. What it showed stays on the screen,
// so everything that shows it needs to know from when it is.
export type Away = {
  home: string;
  // What the home calls itself. Texts use `homeName`.
  name?: string;
  // When the home was last heard. A window that is still waiting for its
  // first connection has nothing from before.
  since?: number;
  state: "reconnecting" | "starting" | "unanswered" | "stopped";
  // Somebody asked to try again, and that is happening now.
  trying?: boolean;
};

// A saved sign-in that is refused, changed or removed is a goodbye, just like
// signing out. Everything else is a drop, and may come back.
const goodbyes = new Set([
  "closed",
  "unauthorized",
  "auth_invalid",
  "account_changed",
  "account_cancelled",
]);

export function saysGoodbye(reason: unknown) {
  return typeof reason === "string" && goodbyes.has(reason);
}

// The home itself no longer takes the sign-in. Closing a connection does not
// end it, and another account is told apart by who it is.
export function endsSignIn(reason: unknown) {
  return reason === "unauthorized" || reason === "auth_invalid";
}

// While connecting, that can also be another home that has the address now. An
// open connection is always with the home itself.
export function mayBeAnotherHome(reason: unknown) {
  return reason === "auth_invalid";
}

export function awayState(away: Away, name = homeName(away)) {
  switch (away.state) {
    case "reconnecting":
      return t("Reconnecting to {0}", name);
    case "starting":
      return t("{0} is starting", name);
    case "unanswered":
      return t("{0} is not answering", name);
    case "stopped":
      return t("{0} is not connected", name);
  }
}

// What a list with rows from before the drop has to say about them.
export function awayNotice(away: Away) {
  const name = homeName(away);
  const time = momentText(away.since ?? Date.now());
  switch (away.state) {
    case "reconnecting":
      return t("Reconnecting. This is how it was at {0}.", time);
    case "starting":
      return t("{0} is starting. This is how it was at {1}.", name, time);
    case "unanswered":
      return t("{0} is not answering. This is how it was at {1}.", name, time);
    case "stopped":
      return t("{0} is not connected. This is how it was at {1}.", name, time);
  }
}

// A state from before the drop is not the state now.
export function wasState(state: string, past: boolean) {
  return past ? t("Was {0}", state) : state;
}
