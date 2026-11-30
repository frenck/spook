/**
 * How serious the worst of Spook's open issues is.
 *
 * Not the mood: that is Spook's happiness, see `happiness.ts`. This only
 * picks how loud the button to the repairs is.
 */
import type { Severity } from "@spook/shared/repairs";

export type State = "clear" | "warning" | "error";

export const stateOf = (counts: Record<Severity, number>): State => {
  if (counts.critical > 0 || counts.error > 0) {
    return "error";
  }
  if (counts.warning > 0) {
    return "warning";
  }
  return "clear";
};
