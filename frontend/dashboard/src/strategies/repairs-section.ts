/** Repairs, as a section of its own. See `common/section.ts`. */
import { defineCardSectionStrategy } from "./common/section";

export default defineCardSectionStrategy({
  part: "repairs",
  name: "Repairs (Spook)",
  description:
    "What is wrong in this home, worst first. Gone when there is nothing to repair.",
  documentationURL: "https://spook.boo/repairs-card",
});
