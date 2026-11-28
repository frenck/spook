/**
 * How the ghost on Overview looks, by what Spook found.
 *
 * Not a score: Spook's happiness is its own piece of work, still being
 * designed. This only says whether anything is open, and how bad the worst
 * of it is.
 */
import type { Severity } from "@spook/shared/repairs";

export type State = "clear" | "warning" | "error";

/** The faces in design/spook/spook.css that go with each state. */
export const MOODS: Record<State, string> = {
  clear: "happy",
  warning: "uneasy",
  error: "spooked",
};

export const stateOf = (counts: Record<Severity, number>): State => {
  if (counts.critical > 0 || counts.error > 0) {
    return "error";
  }
  if (counts.warning > 0) {
    return "warning";
  }
  return "clear";
};
