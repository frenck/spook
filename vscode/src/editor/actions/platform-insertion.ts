import { mapping } from "../../protocol/values.ts";
import { inputSuggestions } from "../completion/action-fields.ts";
import { optionItem } from "../completion/completion-items.ts";
import type { HomeData } from "../home/home-data.ts";
import type { Scope } from "../home/platform-data.ts";
import { operationCard } from "../hover/input-cards.ts";
import type { TargetSlot } from "../target-insertion/target-slot.ts";

export async function platformDetails(
  data: HomeData,
  scope: Scope,
  id: string,
) {
  const meta = (await data.platforms.catalog(scope)).get(id);
  if (!meta) return;

  const metadata = new Map<string, Record<string, unknown>>();
  if (mapping(meta.fields))
    for (const [key, field] of Object.entries(meta.fields))
      if (/^[a-z_][a-z0-9_]*$/.test(key) && mapping(field))
        metadata.set(key, field);

  const modern = id.includes(".");
  const fields = inputSuggestions(
    metadata,
    modern ? [] : scope === "trigger" ? ["trigger", "platform"] : ["condition"],
    await data.platforms.schema(scope, id),
  );
  const target =
    modern && mapping(meta.target)
      ? "device" in meta.target && !("entity" in meta.target)
        ? "device_id"
        : "entity_id"
      : undefined;
  return {
    scope,
    id,
    fields,
    target,
    card: operationCard(scope, id, meta, fields),
  };
}

export type PlatformDetails = NonNullable<
  Awaited<ReturnType<typeof platformDetails>>
>;

export function platformSnippet(
  { scope, id, fields, target }: PlatformDetails,
  { prefix, indent }: Pick<TargetSlot, "prefix" | "indent">,
) {
  let index = 0;
  const lines = [
    "- " + scope + ": " + optionItem({ value: id }, "").insertText,
  ];
  if (target) lines.push("  target:", "    " + target + ": $" + ++index);
  const required = fields.filter((field) => field.required);
  const modern = id.includes(".");
  if (modern && required.length) lines.push("  options:");
  for (const field of required) {
    const key = optionItem({ value: field.id }, "").insertText;
    lines.push((modern ? "    " : "  ") + key + ": $" + ++index);
  }
  return prefix + lines.join("\n" + indent);
}
