import { displayName } from "../../connection/home.ts";
import type { Remote } from "../../connection/session.ts";
import { mapping } from "../../protocol/values.ts";
import type { DocumentKind } from "../drafts/draft.ts";

type DocumentCategory = { id: string; name: string };
export type DocumentCategories = ReadonlyMap<string, DocumentCategory>;

export function canReadCategories(remote: Remote, only?: DocumentKind) {
  const { capabilities } = remote.client.result;
  if (!capabilities.includes("editor.categories")) return false;
  return (["automation", "script"] as const).some(
    (kind) => (!only || only === kind) && capabilities.includes(`${kind}.open`),
  );
}

export async function documentCategories(
  remote: Remote,
  only?: DocumentKind,
): Promise<DocumentCategories> {
  const result = new Map<string, DocumentCategory>();
  if (!canReadCategories(remote, only)) return result;

  // Categories are presentation metadata. A missing registry must never hide files.
  const rows = await remote.client
    .request<unknown>("spook/editor/document_categories")
    .catch(() => undefined);
  if (!Array.isArray(rows)) return result;
  for (const row of rows) {
    if (!mapping(row)) continue;
    const { entity_id, category_id, name } = row;
    if (
      typeof entity_id !== "string" ||
      !/^(automation|script)\.[a-z0-9_]+$/.test(entity_id) ||
      typeof category_id !== "string" ||
      !/^[a-zA-Z0-9_-]+$/.test(category_id)
    )
      continue;
    const label = displayName(name, "");
    if (label) result.set(entity_id, { id: category_id, name: label });
  }
  return result;
}
