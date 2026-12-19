import { isScalar, parseDocument } from "yaml";
import { rows } from "../../completion/action-position.ts";
import { platforms } from "../../configuration/authoring/template-keys.ts";
import type { ConfigurationDocument } from "../../configuration/sections.ts";
import { templateBlocks } from "../../configuration/template-flows.ts";

type Definition = {
  domain: string;
  uniqueId: string;
  start: number;
  end: number;
};

function literal(node: unknown, text: string) {
  if (
    !isScalar(node) ||
    !node.range ||
    node.tag ||
    node.type === "BLOCK_LITERAL" ||
    node.type === "BLOCK_FOLDED" ||
    typeof node.value !== "string" ||
    !node.value.trim() ||
    /[\p{Cc}\p{Cf}]|\{[{%#]|\[\[\[/u.test(node.value)
  )
    return;
  const [start, end] = node.range;
  if (/[\r\n]/.test(text.slice(start, end))) return;
  // Home Assistant can read plain dates, times and booleans differently
  // from the editor. Keep digit-prefixed IDs such as UUIDs intact.
  if (node.type === "PLAIN") {
    if (/^(?:yes|no|on|off)$/i.test(node.value)) return;
    if (/^[+.-]?\d/.test(node.value)) {
      const legacy = parseDocument(node.value, {
        version: "1.1",
        logLevel: "error",
      });
      if (
        legacy.errors.length ||
        !isScalar(legacy.contents) ||
        legacy.contents.value !== node.value
      )
        return;
    }
  }
  return { value: node.value, start, end };
}

export function templateDefinitions(
  doc: ConfigurationDocument,
  area: string | undefined,
): Definition[] {
  const result: Definition[] = [];
  const blocks = templateBlocks(doc, area);
  if (!blocks.length) return result;
  const text = doc.getText();
  for (const block of blocks) {
    const prefix = literal(block.get("unique_id", true), text);
    if (!prefix && block.has("unique_id")) continue;
    for (const { key, value } of block.items) {
      if (
        !isScalar(key) ||
        typeof key.value !== "string" ||
        !platforms.includes(key.value)
      )
        continue;
      for (const row of rows(value)) {
        const id = literal(row.get("unique_id", true), text);
        if (!id) continue;
        // Both tracking and triggered entities prefix an explicit entity ID.
        // The block ID alone never identifies an entity.
        result.push({
          domain: key.value,
          uniqueId: prefix ? prefix.value + "-" + id.value : id.value,
          start: id.start,
          end: id.end,
        });
      }
    }
  }
  return result;
}
