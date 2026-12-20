import type { EditorClient } from "../../protocol/client.ts";
import { mapping } from "../../protocol/values.ts";
import { actionDetails } from "../actions/action-model.ts";
import { actionSnippet } from "../actions/action-insertion.ts";
import { inputSuggestions } from "../completion/action-fields.ts";
import { optionItem } from "../completion/completion-items.ts";
import type { HomeData } from "../home/home-data.ts";
import { targetItems } from "../targets/target-suggestions.ts";
import type { TargetSlot } from "./target-slot.ts";
import { displayName } from "../../connection/home.ts";
import { domainName, readableKey } from "../home/domain-names.ts";
import { actionMetadata } from "../home/action-catalog.ts";

const kinds = ["floor", "area", "label", "device", "entity"] as const;
type Target = { field: `${(typeof kinds)[number]}_id`; id: string };
const sort = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: "base",
});
const requests = {
  action: "get_services_for_target",
  trigger: "get_triggers_for_target",
  condition: "get_conditions_for_target",
};

export async function targetChoices(data: HomeData) {
  const groups = await Promise.all(
    kinds.map(async (kind) => {
      const items = await targetItems(data, kind, "");
      return items
        .map(({ label: id, displayName: name, detail }) => {
          const label = displayName(name, id) || id;
          const info =
            name && detail?.startsWith(name)
              ? detail.slice(name.length).replace(/^ · /, "")
              : detail;
          return {
            label,
            description: [readableKey(kind), label !== id && id]
              .filter(Boolean)
              .join(" · "),
            detail: displayName(info, "") || undefined,
            field: `${kind}_id` as const,
            id,
          };
        })
        .sort(
          (a, b) => sort.compare(a.label, b.label) || a.id.localeCompare(b.id),
        );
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

async function operationMetadata(data: HomeData, kind: TargetSlot["kind"]) {
  if (kind === "action") {
    const { services } = await data.actions();
    return (id: string) => actionMetadata(services, id);
  }
  const catalog = await data.platforms.catalog(kind);
  return (id: string) => catalog.get(id);
}

// Use the home's operation names, but keep the target lookup authoritative
// even when translations or platform descriptions are unavailable.
export async function blockChoices(
  data: HomeData,
  kind: TargetSlot["kind"],
  ids: string[],
) {
  const [titles, metadata] = await Promise.all([
    data.domainTitles().catch(() => undefined),
    operationMetadata(data, kind).catch(() => undefined),
  ]);
  return ids
    .map((id) => {
      const [domain, key] = id.split(".");
      const meta = metadata?.(id);
      const name = displayName(meta?.name, "") || readableKey(key);
      return {
        id,
        label: domainName(domain, titles) + " · " + name,
        description: id,
        detail: displayName(meta?.description, "") || undefined,
      };
    })
    .sort((a, b) => sort.compare(a.label, b.label) || a.id.localeCompare(b.id));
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
