/** Repairs, as a section of its own. See `common/section.ts`. */
import { defineCardSectionStrategy } from "./common/section";

export default defineCardSectionStrategy({
  part: "repairs",
  name: "Repairs (Spook)",
  description:
    "What needs a look in this home, most urgent first. Gone when there is nothing to repair.",
  documentationURL: "https://spook.boo/repairs-card",
});
