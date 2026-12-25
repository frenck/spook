import { mapping } from "../../protocol/values.ts";
import { inputSuggestions } from "../completion/action-fields.ts";
import { optionItem } from "../completion/completion-items.ts";
import type { HomeData } from "../home/home-data.ts";
import type { Scope } from "../home/platform-data.ts";
import { operationCard } from "../hover/input-cards.ts";
import type { TargetSlot } from "../target-insertion/target-slot.ts";

export async function platformFields(
  data: HomeData,
  scope: Scope,
  id: string,
  meta: Record<string, unknown> | undefined,
) {
  const metadata = new Map<string, Record<string, unknown>>();
  if (mapping(meta?.fields))
    for (const [key, field] of Object.entries(meta.fields))
      if (/^[a-z_][a-z0-9_]*$/.test(key) && mapping(field))
        metadata.set(key, field);

  const modern = id.includes(".");
  return inputSuggestions(
    metadata,
    modern ? [] : scope === "trigger" ? ["trigger", "platform"] : ["condition"],
    await data.platforms.schema(scope, id),
  );
}

export async function platformDetails(
  data: HomeData,
  scope: Scope,
  id: string,
) {
  const meta = (await data.platforms.catalog(scope)).get(id);
  if (!meta) return;

  const fields = await platformFields(data, scope, id, meta);
  const target =
    id.includes(".") && mapping(meta.target)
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

type Inputs = Pick<PlatformDetails, "id" | "fields"> & { target?: string };

export function platformInputs(
  { id, fields, target }: Inputs,
  targetValue?: string,
) {
  let index = 0;
  const lines: string[] = [];
  if (target)
    lines.push(
      "target:",
      "  " + target + ": " + (targetValue ?? "$" + ++index),
    );
  const required = fields.filter((field) => field.required);
  const modern = id.includes(".");
  if (modern && required.length) lines.push("options:");
  for (const field of required) {
    const key = optionItem({ value: field.id }, "").insertText;
    lines.push((modern ? "  " : "") + key + ": $" + ++index);
  }
  return lines;
}

export function platformSnippet(
  details: Inputs & { scope: Scope },
  { prefix, indent }: Pick<TargetSlot, "prefix" | "indent">,
  targetValue?: string,
) {
  const lines = [
    "- " +
      details.scope +
      ": " +
      optionItem({ value: details.id }, "").insertText,
    ...platformInputs(details, targetValue).map((line) => "  " + line),
  ];
  return prefix + lines.join("\n" + indent);
}
