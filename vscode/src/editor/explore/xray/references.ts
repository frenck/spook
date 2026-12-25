import { validLinkId } from "../../../connection/entity-link.ts";
import { displayName } from "../../../connection/home.ts";
import type { Remote } from "../../../connection/session.ts";
import { t } from "../../../i18n.ts";
import { can } from "../../../protocol/capabilities.ts";
import { mapping } from "../../../protocol/values.ts";
import { unreadParts } from "./unread.ts";

type Hit = {
  name: string;
  id: string;
  kind: "entity" | "dashboard";
  role: string;
  via?: string;
  possible: boolean;
};

const roles = {
  starts: "Trigger",
  checks: "Condition",
  does: "Action",
  shows: "Display",
};

function routes(through: unknown) {
  const paths = new Set<string>();
  if (Array.isArray(through))
    for (const way of through) {
      if (
        !mapping(way) ||
        (way.kind !== "area" && way.kind !== "floor" && way.kind !== "label")
      )
        continue;
      const label = displayName(way.name, displayName(way.id, ""));
      if (label) paths.add(t(way.kind) + " " + label);
    }
  return [...paths];
}

export type XrayReferences = {
  hits: Hit[];
  truncated: boolean;
  limited?: boolean;
  // The question itself got no answer. Asking again can help.
  failed?: boolean;
  // What Home Assistant says it did not read, in words.
  unread?: string[];
};

export async function xrayReferences(
  remote: Remote,
  id: string,
): Promise<XrayReferences> {
  const hits: Hit[] = [];
  if (!validLinkId("entity", id) || !can(remote, "xray.browse"))
    return { hits, truncated: true };
  const impact = await remote.client
    .request("spook/xray/impact", { entity_id: id })
    .catch(() => undefined);
  if (
    !mapping(impact) ||
    !mapping(impact.thing) ||
    impact.thing.entity_id !== id ||
    !mapping(impact.uses)
  )
    return { hits, truncated: true, failed: true };

  const unread = unreadParts(impact.not_read);
  const seen = new Set<string>();
  for (const group of [
    "automation",
    "script",
    "scene",
    "group",
    "helper",
    "template",
    "dashboard",
  ]) {
    const rows = impact.uses[group];
    if (!Array.isArray(rows)) continue;
    for (const row of rows) {
      if (!mapping(row) || typeof row.id !== "string") continue;
      const direct = Array.isArray(row.entities) && row.entities.includes(id);
      const via = direct ? [] : routes(row.through);
      // A device target can act on a different entity of the same device.
      const possible = !direct && !via.length;
      if (
        possible &&
        (row.device !== true || !validLinkId("device", impact.thing.device_id))
      )
        continue;
      if (possible) via.push(t("device"));
      const role =
        Object.entries(roles)
          .filter(
            ([key]) => Array.isArray(row.roles) && row.roles.includes(key),
          )
          .map(([, label]) => t(label))
          .join(", ") || t("Reference");
      const kind = group === "dashboard" ? "dashboard" : "entity";
      const ids = group === "helper" ? row.id.split(", ") : [row.id];
      for (const target of ids) {
        if (
          kind === "dashboard"
            ? !/^[a-z0-9_-]+$/.test(target)
            : !validLinkId("entity", target) || target === id
        )
          continue;
        const key = kind + "/" + target;
        if (seen.has(key)) continue;
        if (hits.length >= 500)
          return { hits, truncated: true, limited: true, unread };
        seen.add(key);
        hits.push({
          name: ids.length === 1 ? displayName(row.name, target) : target,
          id: target,
          kind,
          role,
          ...(via.length ? { via: via.join(", ") } : {}),
          possible,
        });
      }
    }
  }
  return { hits, truncated: unread.length > 0, unread };
}
