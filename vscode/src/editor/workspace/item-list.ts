import { t } from "../../i18n.ts";
import { mapping } from "../../protocol/values.ts";
import type { DocumentKind, DocumentRef } from "../drafts/draft.ts";
import { documentReference, isKind } from "../drafts/kinds.ts";

type ListedItem = { ref: DocumentRef; key: string };

// The items in an answer of Home Assistant. One row that is wrong makes the
// whole list useless: a search or the debugger could take the wrong item.
export function readItemList(rows: unknown) {
  if (!Array.isArray(rows))
    throw new Error(t("Home Assistant did not return a file list."));

  const items: ListedItem[] = [];
  // Home Assistant could not read these. That says nothing about what is there.
  const unreadable = new Map<DocumentKind, string>();
  const ids = new Set<string>();
  const keys = new Set<string>();
  for (const value of rows) {
    const row = mapping(value) ? value : {};
    const { kind, id, key, unreadable: problem } = row;
    if (typeof problem === "string" && isKind(kind)) {
      unreadable.set(kind, problem);
      continue;
    }

    if (typeof key !== "string" || !key.trim())
      throw new Error(t("Missing Home Assistant item key."));
    const ref = documentReference(row);
    if (!ref) throw new Error(t("Invalid Home Assistant item reference."));
    if (kind === "dashboard" && key !== id)
      throw new Error(t("Dashboard path and item key do not match."));

    const uniqueId = ref.kind + ":" + ref.id;
    const uniqueKey = ref.kind + ":" + key;
    if (ids.has(uniqueId) || keys.has(uniqueKey))
      throw new Error(t("Ambiguous Home Assistant file list."));
    ids.add(uniqueId);
    keys.add(uniqueKey);
    items.push({ ref, key });
  }
  return { items, unreadable };
}
