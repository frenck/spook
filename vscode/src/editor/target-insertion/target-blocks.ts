import type { EditorClient } from "../../protocol/client.ts";
import { mapping } from "../../protocol/values.ts";
import { actionDetails } from "../actions/action-model.ts";
import { actionSnippet } from "../actions/action-insertion.ts";
import { inputSuggestions } from "../completion/action-fields.ts";
import { optionItem } from "../completion/completion-items.ts";
import type { HomeData } from "../home/home-data.ts";
import { targetItems } from "../targets/target-suggestions.ts";
import type { TargetSlot } from "./target-slot.ts";

type Target = { field: "entity_id" | "device_id" | "area_id"; id: string };
const requests = {
  action: "get_services_for_target",
  trigger: "get_triggers_for_target",
  condition: "get_conditions_for_target",
};

export async function targetChoices(data: HomeData) {
  const groups = await Promise.all(
    (["area", "device", "entity"] as const).map(async (kind) => {
      const items = await targetItems(data, kind, "");
      return items.map((item) => ({
        label: item.label,
        description: kind,
        detail: item.detail,
        field: `${kind}_id` as const,
        id: item.label,
      }));
    }),
  );
  return groups.flat();
}

// Keep the original target. The server expands membership for matching only.
export async function applicableBlocks(
  client: Pick<EditorClient, "request">,
  kind: TargetSlot["kind"],
  target: Target,
) {
  const values = await client.request(requests[kind], {
    target: { [target.field]: target.id },
  });
  if (!Array.isArray(values)) throw new Error("Invalid target response");
  const ids = new Set<string>();
  for (const id of values)
    if (typeof id === "string" && /^[a-z0-9_]+\.[a-z0-9_]+$/.test(id))
      ids.add(id);
  return [...ids].sort();
}

export async function targetSnippet(
  data: HomeData,
  slot: TargetSlot,
  target: Target,
  id: string,
) {
  const { kind, prefix, indent } = slot;
  const value = JSON.stringify(target.id);
  if (kind === "action") {
    const details = await actionDetails(data, id);
    if (!details) return;
    return actionSnippet({ ...details, target: target.field }, slot, value);
  }

  const meta = (await data.platforms.catalog(kind)).get(id);
  const fields = new Map<string, Record<string, unknown>>();
  if (mapping(meta?.fields))
    for (const [key, field] of Object.entries(meta.fields))
      if (/^[a-z_][a-z0-9_]*$/.test(key) && mapping(field))
        fields.set(key, field);
  const schema = await data.platforms.schema(kind, id);
  const required = inputSuggestions(fields, [], schema).filter(
    (field) => field.required,
  );
  const lines = [
    "- " + kind + ": " + id,
    "  target:",
    "    " + target.field + ": " + value,
  ];
  if (required.length) {
    lines.push("  options:");
    for (const [index, field] of required.entries()) {
      const key = optionItem({ value: field.id }, "").insertText;
      lines.push("    " + key + ": $" + (index + 1));
    }
  }
  return prefix + lines.join("\n" + indent);
}
