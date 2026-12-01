/** Unavailable devices, as a section of its own. See `common/section.ts`. */
import { defineCardSectionStrategy } from "./common/section";

export default defineCardSectionStrategy({
  part: "unavailable_devices",
  name: "Unavailable devices (Spook)",
  description:
    "The devices that dropped off, longest gone first. Gone when all are there.",
  documentationURL: "https://spook.boo/unavailable-devices-card",
});
