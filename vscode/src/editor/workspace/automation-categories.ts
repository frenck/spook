import { displayName } from "../../connection/home.ts";
import type { Remote } from "../../connection/session.ts";
import { mapping } from "../../protocol/values.ts";

export type AutomationCategory = { id: string; name: string };
export type AutomationCategories = ReadonlyMap<string, AutomationCategory>;

export async function automationCategories(
  remote: Remote,
): Promise<AutomationCategories> {
  const { client } = remote;
  const result = new Map<string, AutomationCategory>();
  if (!client.result.capabilities.includes("automation.categories"))
    return result;

  // Categories are presentation metadata. A missing registry must never hide files.
  const rows = await client
    .request<unknown>("spook/editor/automation_categories")
    .catch(() => undefined);
  if (!Array.isArray(rows)) return result;
  for (const row of rows) {
    if (!mapping(row)) continue;
    const { entity_id, category_id, name } = row;
    if (
      typeof entity_id !== "string" ||
      !/^automation\.[a-z0-9_]+$/.test(entity_id) ||
      typeof category_id !== "string" ||
      !/^[a-zA-Z0-9_-]+$/.test(category_id)
    )
      continue;
    const label = displayName(name, "");
    if (label) result.set(entity_id, { id: category_id, name: label });
  }
  return result;
}
