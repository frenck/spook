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
  // The person asked to try again, and that is happening now.
  trying?: boolean;
};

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
