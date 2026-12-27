import { displayName } from "../../connection/home.ts";
import type { Remote } from "../../connection/session.ts";
import { can } from "../../protocol/capabilities.ts";
import { mapping } from "../../protocol/values.ts";

export type Ownership = {
  source: "file" | "managed";
  blueprint?: string;
  scriptKey?: string;
  sceneKey?: string;
  labels?: string[];
};

export function documentOwnership(remote: Remote) {
  return askOwnership(remote).catch(() => new Map<string, Ownership>());
}

// For who has to know that there was no answer.
export async function askOwnership(remote: Remote) {
  if (!can(remote, "editor.ownership")) return new Map<string, Ownership>();
  return ownershipRows(await remote.client.request("spook/editor/ownership"));
}

export function ownershipRows(rows: unknown) {
  const result = new Map<string, Ownership>();
  if (!Array.isArray(rows)) return result;
  const seen = new Set<string>();
  for (const row of rows) {
    if (!mapping(row)) continue;
    const { entity_id: id, ownership, blueprint_path, script_key } = row;
    if (
      typeof id !== "string" ||
      !/^(automation|script|scene)\.[a-z0-9_]+$/.test(id)
    )
      continue;
    if (seen.has(id)) {
      result.delete(id);
      continue;
    }
    seen.add(id);
    if (ownership !== "managed" && ownership !== "file") continue;
    const labels = Array.isArray(row.labels)
      ? row.labels.map((value) => displayName(value, "")).filter(Boolean)
      : [];
    result.set(id, {
      ...(labels.length ? { labels } : {}),
      source: ownership,
      ...(id.startsWith("scene.") &&
        typeof row.scene_key === "string" &&
        row.scene_key.trim() && { sceneKey: row.scene_key }),
      blueprint: displayName(blueprint_path, ""),
      scriptKey:
        typeof script_key === "string" && /^[a-z0-9_]+$/.test(script_key)
          ? script_key
          : undefined,
    });
  }
  return result;
}

export type DashboardSource =
  "generated" | "strategy" | "stored" | "unverified";

export async function dashboardSources(remote: Remote) {
  const sources = new Map<string, DashboardSource>();
  const raw = await remote.client.request("spook/editor/dashboard_sources", {});
  if (mapping(raw))
    for (const [path, kind] of Object.entries(raw)) {
      if (kind === "generated" || kind === "strategy" || kind === "stored")
        sources.set(path, kind);
    }
  return sources;
}
