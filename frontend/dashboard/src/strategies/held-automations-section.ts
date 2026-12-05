/** Held automations, as a section of its own. See `common/section.ts`. */
import { defineCardSectionStrategy } from "./common/section";

export default defineCardSectionStrategy({
  part: "held_automations",
  name: "Held automations (Spook)",
  description:
    "The automations snoozed or on for a while, and when they come back. Gone when none are.",
  documentationURL: "https://spook.boo/held-automations-card",
});
