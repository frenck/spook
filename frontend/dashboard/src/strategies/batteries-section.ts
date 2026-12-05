/** Batteries, as a section of its own. See `common/section.ts`. */
import { defineCardSectionStrategy } from "./common/section";

export default defineCardSectionStrategy({
  part: "batteries",
  name: "Batteries (Spook)",
  description:
    "The batteries that need attention, lowest first. Gone when all are fine.",
  documentationURL: "https://spook.boo/batteries-card",
});
