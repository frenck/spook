import { mapping } from "../../protocol/values.ts";

// Keep just the identifiers and display text needed by template helpers.
export function configEntries(raw: unknown) {
  const entries: { id: string; title: string; domain: string }[] = [];
  if (!Array.isArray(raw)) return entries;
  for (const row of raw) {
    if (!mapping(row)) continue;
    const { entry_id: id, title, domain } = row;
    if (
      typeof id !== "string" ||
      !/^[a-zA-Z0-9_-]+$/.test(id) ||
      typeof domain !== "string" ||
      !/^[a-z0-9_]+$/.test(domain) ||
      typeof title !== "string" ||
      /[\p{Cc}\p{Cf}]/u.test(title)
    )
      continue;
    entries.push({ id, title, domain });
  }
  return entries;
}
