/**
 * The exclusions page without the page: what carries Spook's label, by
 * kind, with the names Home Assistant shows for it, and where to go to take
 * the label off. Plain functions, so the tests need no Home Assistant.
 */
import type { HomeAssistant } from "@spook/shared/hass";
import type { SpookExclusions } from "@spook/shared/websocket/exclusions-list";

/** What can carry Spook's label, broadest first: the order of the page. */
export const EXCLUDED_KINDS = ["area", "device", "entity"] as const;
export type ExcludedKind = (typeof EXCLUDED_KINDS)[number];

/** What each kind looks like on the page. */
export const KIND_ICONS: Record<ExcludedKind, string> = {
  area: "i-mdi-texture-box",
  device: "i-mdi-devices",
  entity: "i-mdi-shape-outline",
};

/** One thing that carries the label. */
export interface ExcludedThing {
  kind: ExcludedKind;
  /** Its ID: an entity ID, a device ID, an area ID. */
  id: string;
  /** Its name the way Home Assistant shows it, or its ID when unknown. */
  name: string;
  /** What it is, in a few words, like the maker and model of a device. */
  detail: string | undefined;
  /**
   * Whether `hass` knows it. A disabled entity carries the label and is
   * left out too, but the frontend does not hold it.
   */
  known: boolean;
}

/** Everything of one kind that carries the label. */
export interface ExcludedGroup {
  kind: ExcludedKind;
  things: ExcludedThing[];
}

const entity = (hass: HomeAssistant, entityId: string): ExcludedThing => {
  const state = hass.states[entityId];
  const friendlyName = state?.attributes.friendly_name;
  const named = typeof friendlyName === "string";
  return {
    kind: "entity",
    id: entityId,
    name: named ? friendlyName : entityId,
    // Under its name, the ID. Once is enough when the ID is all there is.
    detail: named ? entityId : undefined,
    known: entityId in hass.entities || state !== undefined,
  };
};

const device = (hass: HomeAssistant, deviceId: string): ExcludedThing => {
  const found = hass.devices[deviceId];
  const madeBy = [found?.manufacturer, found?.model].filter(Boolean);
  return {
    kind: "device",
    id: deviceId,
    name: found?.name_by_user || found?.name || deviceId,
    detail: madeBy.length > 0 ? madeBy.join(" · ") : undefined,
    known: found !== undefined,
  };
};

const area = (hass: HomeAssistant, areaId: string): ExcludedThing => {
  const found = hass.areas[areaId];
  return {
    kind: "area",
    id: areaId,
    name: found?.name || areaId,
    detail: undefined,
    known: found !== undefined,
  };
};

/**
 * What carries the label, by kind, each sorted by name the way a person
 * reads them. A kind nothing carries the label of is left out.
 */
export const groupExclusions = (
  exclusions: SpookExclusions,
  hass: HomeAssistant,
): ExcludedGroup[] => {
  const byName = (a: ExcludedThing, b: ExcludedThing) =>
    a.name.localeCompare(b.name, hass.language);

  const things: Record<ExcludedKind, ExcludedThing[]> = {
    area: exclusions.areas.map((id) => area(hass, id)),
    device: exclusions.devices.map((id) => device(hass, id)),
    entity: exclusions.entities.map((id) => entity(hass, id)),
  };

  return EXCLUDED_KINDS.map((kind) => ({
    kind,
    things: things[kind].sort(byName),
  })).filter((group) => group.things.length > 0);
};

/**
 * Where in Home Assistant the label comes off a device or an area: its own
 * page, with the pencil. An entity has no page: it gets its settings in the
 * more info dialog.
 */
export const pathOf = (thing: ExcludedThing): string | undefined => {
  switch (thing.kind) {
    case "area":
      return `/config/areas/area/${encodeURIComponent(thing.id)}`;
    case "device":
      return `/config/devices/device/${encodeURIComponent(thing.id)}`;
    default:
      return undefined;
  }
};

/** Settings, Labels, where Home Assistant manages its labels. */
export const LABELS_PATH = "/config/labels";
