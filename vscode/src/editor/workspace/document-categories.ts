import { displayName } from "../../connection/home.ts";
import type { Remote } from "../../connection/session.ts";
import { mapping } from "../../protocol/values.ts";
import type { DocumentKind } from "../drafts/draft.ts";

type DocumentCategory = { id: string; name: string };
export type DocumentCategories = ReadonlyMap<string, DocumentCategory>;

const legacy = "spook/editor/automation_categories";

export function categoryCommand(remote: Remote, only?: DocumentKind) {
  const { capabilities } = remote.client.result;
  const automations =
    (!only || only === "automation") &&
    capabilities.includes("automation.open");
  const scripts =
    (!only || only === "script") && capabilities.includes("script.open");
  if ((automations || scripts) && capabilities.includes("editor.categories"))
    return "spook/editor/document_categories";
  if (automations && capabilities.includes("automation.categories"))
    return legacy;
  return undefined;
}

export async function documentCategories(
  remote: Remote,
  only?: DocumentKind,
): Promise<DocumentCategories> {
  const { client } = remote;
  const result = new Map<string, DocumentCategory>();
  const command = categoryCommand(remote, only);
  if (!command) return result;

  // Categories are presentation metadata. A missing registry must never hide files.
  const rows = await client.request<unknown>(command).catch(() => undefined);
  if (!Array.isArray(rows)) return result;
  for (const row of rows) {
    if (!mapping(row)) continue;
    const { entity_id, category_id, name } = row;
    if (
      typeof entity_id !== "string" ||
      !/^(automation|script)\.[a-z0-9_]+$/.test(entity_id) ||
      (command === legacy && entity_id.startsWith("script.")) ||
      typeof category_id !== "string" ||
      !/^[a-zA-Z0-9_-]+$/.test(category_id)
    )
      continue;
    const label = displayName(name, "");
    if (label) result.set(entity_id, { id: category_id, name: label });
  }
  return result;
}
