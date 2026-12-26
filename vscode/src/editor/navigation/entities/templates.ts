import { isScalar } from "yaml";

import { rows } from "../../automations/automation-rows.ts";
import { platforms } from "../../configuration/authoring/template-keys.ts";
import type { ConfigurationDocument } from "../../configuration/sections.ts";
import { templateBlocks } from "../../configuration/template-flows.ts";
import { type Definition, literalId } from "./literal-id.ts";

export function templateDefinitions(
  doc: ConfigurationDocument,
  area: string | undefined,
): Definition[] {
  const result: Definition[] = [];
  const blocks = templateBlocks(doc, area);
  if (!blocks.length) return result;
  const text = doc.getText();
  for (const block of blocks) {
    const prefix = literalId(block.get("unique_id", true), text, "template");
    if (!prefix && block.has("unique_id")) continue;
    for (const { key, value } of block.items) {
      if (
        !isScalar(key) ||
        typeof key.value !== "string" ||
        !platforms.includes(key.value)
      )
        continue;
      for (const row of rows(value)) {
        const id = literalId(row.get("unique_id", true), text, "template");
        if (!id) continue;
        // Both tracking and triggered entities prefix an explicit entity ID.
        // The block ID alone never identifies an entity.
        result.push({
          ...id,
          domain: key.value,
          uniqueId: prefix ? prefix.uniqueId + "-" + id.uniqueId : id.uniqueId,
        });
      }
    }
  }
  return result;
}
