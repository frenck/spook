/**
 * A section strategy of Spook: one of Spook's cards, alone in a section,
 * the way it sits on the Spook dashboard. Picked from the add section
 * dialog.
 */
import type { HomeAssistant } from "@spook/shared/hass";
import { defineSectionStrategy } from "../../registration";
import { cardSection, partName, type Part } from "../spook/layouts";

interface SectionStrategyOptions {
  /** Which card. Its type, `spook-<part>`, is forever once shipped. */
  part: Part;
  name: string;
  description: string;
  documentationURL: string;
}

export const defineCardSectionStrategy = ({
  part,
  ...picker
}: SectionStrategyOptions) => {
  const type = partName(part);

  return defineSectionStrategy({
    ...picker,
    type,
    element: class extends HTMLElement {
      static async generate(_config: unknown, hass: HomeAssistant) {
        return cardSection(hass, part);
      }

      /** Nothing in it comes from the home: the card follows it. */
      static shouldRegenerate() {
        return false;
      }

      /** The add section dialog shows a preview of what it gets. */
      static getStubConfig() {
        return { type: `custom:${type}` };
      }
    },
  });
};
