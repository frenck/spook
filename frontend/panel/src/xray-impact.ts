/**
 * What uses one device, read for its page: the places that use it, grouped
 * by what they do with it.
 *
 * Starts, Checks, Acts on it and Shows are what the backend tells of an
 * automation, script, scene or dashboard, and of a template entity from
 * YAML with triggers, read like an automation. A group, helper or template
 * without a role makes something of what it names: it builds on it.
 * An automation or script whose role is not told, like one with a step of
 * a shape Spook does not know, only names it: how, I cannot tell. That is
 * said, never guessed.
 *
 * A place with more than one role is one place: it shows once, under its
 * first, and says the others. So every count is of places, never doubled.
 *
 * A plain function of the answer, like `readUses`.
 */
import type {
  XrayImpact,
  XrayImpactPlace,
  XrayRole,
} from "@spook/shared/websocket/xray-impact";
import {
  XRAY_PLACE_KINDS,
  type XrayPlaceKind,
  type XrayPlaceKinds,
} from "@spook/shared/websocket/xray-usage-counts";
import { readNotRead, type NotReadHome } from "./xray-uses";

/** The groups of the page, in the order it shows them. */
export const IMPACT_GROUPS = [
  "starts",
  "checks",
  "does",
  "shows",
  "builds",
  "names",
] as const;

export type ImpactGroupKey = (typeof IMPACT_GROUPS)[number];

/** The kinds that make something of what they name, without a role told. */
const BUILDING: ReadonlySet<XrayPlaceKind> = new Set([
  "group",
  "helper",
  "template",
]);

/** One place that uses the device, under one group. */
export interface ImpactRow {
  kind: XrayPlaceKind;
  place: XrayImpactPlace;
  /** Its other roles, after the one it is grouped by. */
  also: XrayRole[];
}

export interface ImpactGroup {
  key: ImpactGroupKey;
  rows: ImpactRow[];
}

export interface ImpactReading extends NotReadHome {
  /** Only the groups with a place in them, in the order of `IMPACT_GROUPS`. */
  groups: ImpactGroup[];
  /** Every place that uses it, once. */
  places: number;
  /** Those places, by kind. */
  kinds: XrayPlaceKinds;
}

/** The group a place goes under, and the roles it says besides. */
export const groupOf = (
  kind: XrayPlaceKind,
  roles: readonly XrayRole[],
): { group: ImpactGroupKey; also: XrayRole[] } => {
  const [first, ...also] = roles;
  if (first !== undefined) {
    return { group: first, also };
  }
  return { group: BUILDING.has(kind) ? "builds" : "names", also: [] };
};

export const readImpact = (impact: XrayImpact): ImpactReading => {
  const grouped = new Map<ImpactGroupKey, ImpactRow[]>();
  const kinds: XrayPlaceKinds = {};
  let places = 0;

  // In Spook's order of kinds, by name within each: the order the backend
  // sends them in.
  for (const kind of XRAY_PLACE_KINDS) {
    for (const place of impact.uses[kind] ?? []) {
      const { group, also } = groupOf(kind, place.roles);
      const rows = grouped.get(group) ?? [];
      rows.push({ kind, place, also });
      grouped.set(group, rows);
      kinds[kind] = (kinds[kind] ?? 0) + 1;
      places += 1;
    }
  }

  // What I could not read asks of each place: may it use this device? For
  // a place that is a row here, that is answered: it does. So it is not
  // asked again.
  const shown = new Set(
    [...grouped.values()].flatMap((each) =>
      each.map((row) => `${row.kind}:${row.place.id}`),
    ),
  );
  const notRead = {
    ...impact.not_read,
    unsure: impact.not_read.unsure.filter(
      (place) => !shown.has(`${place.kind}:${place.id}`),
    ),
  };

  return {
    groups: IMPACT_GROUPS.filter((key) => grouped.has(key)).map((key) => ({
      key,
      rows: grouped.get(key)!,
    })),
    places,
    kinds,
    ...readNotRead(notRead),
  };
};
