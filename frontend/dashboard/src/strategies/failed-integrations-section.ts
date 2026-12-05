/** Failed integrations, as a section of its own. See `common/section.ts`. */
import { defineCardSectionStrategy } from "./common/section";

export default defineCardSectionStrategy({
  part: "failed_integrations",
  name: "Failed integrations (Spook)",
  description:
    "The integrations that failed to set up or keep retrying. Gone when all is well.",
  documentationURL: "https://spook.boo/failed-integrations-card",
});
