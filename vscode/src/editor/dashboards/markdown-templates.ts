import { isScalar, type Scalar, type YAMLMap } from "yaml";

import { cardSlots } from "./card-position.ts";
import { safeMaps } from "./reference-source.ts";

// Keep node identity and source ranges for the template reader. Badges,
// picture elements and entity rows are not card slots.
export function markdownTemplates(root: YAMLMap): Set<Scalar> {
  const values = new Set<Scalar>();
  for (const card of cardSlots(root, safeMaps(root))) {
    if (card.get("type") !== "markdown") continue;
    const content = card.get("content", true);
    if (
      isScalar(content) &&
      !content.tag &&
      !content.anchor &&
      typeof content.value === "string"
    )
      values.add(content);
  }
  return values;
}
