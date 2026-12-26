import { validLinkId } from "../../../connection/entity-link.ts";
import { displayName } from "../../../connection/home.ts";
import type { Remote } from "../../../connection/session.ts";
import { t } from "../../../i18n.ts";
import { can } from "../../../protocol/capabilities.ts";
import { mapping, mappings } from "../../../protocol/values.ts";
import { consumerIds, consumerKinds, roleNames } from "./relationships.ts";
import { unreadParts } from "./unread.ts";

type Hit = {
  name: string;
  id: string;
  kind: "entity" | "dashboard";
  role: string;
  via?: string;
  possible: boolean;
};

function routes(through: unknown) {
  const paths = new Set<string>();
  for (const { kind, name, id } of mappings(through)) {
    if (kind !== "area" && kind !== "floor" && kind !== "label") continue;
    const label = displayName(name, displayName(id, ""));
    if (label) paths.add(t(kind) + " " + label);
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
  // Without an answer the result says that it failed.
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
  for (const group of consumerKinds)
    for (const row of mappings(impact.uses[group])) {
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

      const role = roleNames(row.roles) || t("Reference");
      const consumers = consumerIds(group, row.id);
      for (const { kind, id: consumer } of consumers) {
        const key = kind + "/" + consumer;
        if (consumer === id || seen.has(key)) continue;
        if (hits.length >= 500)
          return { hits, truncated: true, limited: true, unread };
        seen.add(key);
        hits.push({
          name:
            consumers.length === 1 ? displayName(row.name, consumer) : consumer,
          id: consumer,
          kind,
          role,
          ...(via.length ? { via: via.join(", ") } : {}),
          possible,
        });
      }
    }
  return { hits, truncated: unread.length > 0, unread };
}
