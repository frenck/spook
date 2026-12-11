/**
 * What Spook skips, without the page: what it keeps out, by kind, with
 * the names Home Assistant shows for it. On Spook's own list, by its label,
 * or both. And what could go on the list, for the dialog that puts it
 * there. Plain functions, so the tests need no Home Assistant.
 */
import type { HomeAssistant } from "@spook/shared/hass";
import type {
  SpookExclusionKind,
  SpookExclusionList,
  SpookExclusionsAnswer,
} from "@spook/shared/websocket/exclusions-list";
import type { SpookIssueOwner } from "@spook/shared/websocket/issues-owners";
import type { SpookRule } from "@spook/shared/websocket/rules-list";

/** Every kind Spook's list holds, broadest first: the order of the page. */
export const EXCLUDED_KINDS = [
  "floor",
  "area",
  "device",
  "entity",
  "dashboard",
  "config_entry",
  "blueprint",
  "assist_pipeline",
  "label",
  "notify_service",
  "dashboard_resource",
  "www_folder",
] as const satisfies readonly SpookExclusionKind[];
export type ExcludedKind = (typeof EXCLUDED_KINDS)[number];

/** Where each kind is in the answer of `spook/exclusions/list`. */
export const LIST_KEYS: Record<ExcludedKind, keyof SpookExclusionList> = {
  floor: "floors",
  area: "areas",
  device: "devices",
  entity: "entities",
  dashboard: "dashboards",
  config_entry: "config_entries",
  blueprint: "blueprints",
  assist_pipeline: "assist_pipelines",
  label: "labels",
  notify_service: "notify_services",
  dashboard_resource: "dashboard_resources",
  www_folder: "www_folders",
};

/**
 * The entities with a name of their own: an automation is an automation,
 * not an entity. By domain, under `exclusions_page.entity_names`.
 */
export const ENTITY_NAMES: ReadonlySet<string> = new Set([
  "alert",
  "automation",
  "group",
  "person",
  "scene",
  "script",
]);

/** What each kind looks like on the page. */
export const KIND_ICONS: Record<ExcludedKind, string> = {
  floor: "i-mdi-home-floor-1",
  area: "i-mdi-texture-box",
  device: "i-mdi-devices",
  entity: "i-mdi-shape-outline",
  dashboard: "i-mdi-view-dashboard-outline",
  config_entry: "i-mdi-puzzle-outline",
  blueprint: "i-mdi-file-document-outline",
  assist_pipeline: "i-mdi-microphone-message",
  label: "i-mdi-label-outline",
  notify_service: "i-mdi-message-badge-outline",
  dashboard_resource: "i-mdi-file-code-outline",
  www_folder: "i-mdi-folder-outline",
};

/**
 * The kinds the dialog can put on the list: those Home Assistant tells the
 * frontend about. A notify service, a dashboard resource and a folder in
 * `www` are not among them yet. On the list, they show and come off all
 * the same.
 */
export const PICKABLE_KINDS = [
  "floor",
  "area",
  "device",
  "entity",
  "dashboard",
  "config_entry",
  "blueprint",
  "assist_pipeline",
  "label",
] as const satisfies readonly ExcludedKind[];

/**
 * The kinds whose names come from a registry over the websocket, not from
 * `hass`. Entities, devices and areas are in `hass` already.
 */
export const NAMED_KINDS = [
  "floor",
  "dashboard",
  "config_entry",
  "blueprint",
  "assist_pipeline",
  "label",
] as const satisfies readonly ExcludedKind[];
export type NamedKind = (typeof NAMED_KINDS)[number];

/** What a registry calls one thing, and what it is, in a few words. */
export interface Named {
  name: string;
  detail?: string;
}

/**
 * The names of the things of each named kind, by ID. A kind not in it was
 * not asked, or the ask failed: its things go by their ID then, and are not
 * said to be gone.
 */
export type Names = Partial<Record<NamedKind, ReadonlyMap<string, Named>>>;

/**
 * The entities Spook's rules report on: an automation that uses something
 * gone, a scene, a group, a person. The dialog offers these first, rather
 * than every sensor of the house.
 */
export const REPORTED_DOMAINS = [
  "automation",
  "script",
  "scene",
  "group",
  "person",
  "alert",
];

/** One thing Spook keeps out. */
export interface ExcludedThing {
  kind: ExcludedKind;
  /** The ID it is excluded by: an entity ID, a URL path, `domain:path`. */
  id: string;
  /** Its name the way Home Assistant shows it, or its ID when it has none. */
  name: string;
  /** Whether the name is the ID itself, shown as the ID it is. */
  raw: boolean;
  /** What it is, in a few words, like the maker and model of a device. */
  detail: string | undefined;
  /**
   * Whether anything has this ID right now, as far as the frontend can
   * tell. A disabled entity is not in `hass`; an entity on the list can be
   * there only some of the time. Both stay excluded.
   */
  known: boolean;
  /** Whether it is on Spook's own list, and comes off with a button here. */
  listed: boolean;
  /** Whether it carries Spook's label, and comes off in Home Assistant. */
  viaLabel: boolean;
}

/** Everything of one kind that is kept out. */
export interface ExcludedGroup {
  kind: ExcludedKind;
  things: ExcludedThing[];
}

type Described = Pick<ExcludedThing, "name" | "raw" | "detail" | "known">;

const byId = (id: string): Described => ({
  name: id,
  raw: true,
  detail: undefined,
  known: true,
});

const describeEntity = (hass: HomeAssistant, entityId: string): Described => {
  const state = hass.states[entityId];
  const friendlyName = state?.attributes.friendly_name;
  const named = typeof friendlyName === "string";
  return {
    name: named ? friendlyName : entityId,
    raw: !named,
    // Under its name, the ID. Once is enough when the ID is all there is.
    detail: named ? entityId : undefined,
    known: entityId in hass.entities || state !== undefined,
  };
};

const describeDevice = (hass: HomeAssistant, deviceId: string): Described => {
  const found = hass.devices[deviceId];
  const name = found?.name_by_user || found?.name;
  const madeBy = [found?.manufacturer, found?.model].filter(Boolean);
  return {
    name: name || deviceId,
    raw: !name,
    detail: madeBy.length > 0 ? madeBy.join(" · ") : undefined,
    known: found !== undefined,
  };
};

const describeArea = (hass: HomeAssistant, areaId: string): Described => {
  const found = hass.areas[areaId];
  return {
    name: found?.name || areaId,
    raw: !found?.name,
    detail: undefined,
    known: found !== undefined,
  };
};

const describeNamed = (
  names: Names,
  kind: NamedKind,
  id: string,
): Described => {
  const known = names[kind];
  if (!known) {
    return byId(id);
  }

  const found = known.get(id);
  if (!found) {
    return { ...byId(id), known: false };
  }
  return { name: found.name, raw: false, detail: found.detail, known: true };
};

/** What one thing of a kind is called, and whether anything has its ID. */
export const describe = (
  kind: ExcludedKind,
  id: string,
  hass: HomeAssistant,
  names: Names,
): Described => {
  switch (kind) {
    case "entity":
      return describeEntity(hass, id);
    case "device":
      return describeDevice(hass, id);
    case "area":
      return describeArea(hass, id);
    case "notify_service":
    case "dashboard_resource":
    case "www_folder":
      // No registry the frontend can ask: the ID is what there is.
      return byId(id);
    default:
      return describeNamed(names, kind, id);
  }
};

/** What carries the label, for the kinds that can carry it. */
const labelledOf = (
  answer: SpookExclusionsAnswer,
  kind: ExcludedKind,
): string[] => {
  switch (kind) {
    case "entity":
      return answer.entities;
    case "device":
      return answer.devices;
    case "area":
      return answer.areas;
    default:
      return [];
  }
};

/**
 * Everything Spook keeps out, by kind, each sorted by name the way a person
 * reads them. What is on the list and carries the label is one row, with
 * both said. A kind with nothing kept out is left out.
 */
export const groupExclusions = (
  answer: SpookExclusionsAnswer,
  hass: HomeAssistant,
  names: Names = {},
): ExcludedGroup[] => {
  const byName = (a: ExcludedThing, b: ExcludedThing) =>
    a.name.localeCompare(b.name, hass.language);

  return EXCLUDED_KINDS.map((kind) => {
    const listed = new Set(answer.excluded[LIST_KEYS[kind]]);
    const labelled = new Set(labelledOf(answer, kind));
    const things = [...new Set([...listed, ...labelled])].map((id) => ({
      kind,
      id,
      ...describe(kind, id, hass, names),
      listed: listed.has(id),
      viaLabel: labelled.has(id),
    }));
    return { kind, things: things.sort(byName) };
  }).filter((group) => group.things.length > 0);
};

/** One thing the dialog can put on the list. */
export interface Candidate {
  kind: ExcludedKind;
  id: string;
  name: string;
  detail: string | undefined;
}

const toCandidate = (
  kind: ExcludedKind,
  id: string,
  hass: HomeAssistant,
  names: Names,
): Candidate => {
  const { name, detail } = describe(kind, id, hass, names);
  return { kind, id, name, detail: detail ?? (name === id ? undefined : id) };
};

const idsOf = (kind: PickableKind, hass: HomeAssistant, names: Names) => {
  switch (kind) {
    case "entity":
      // An entity with a state, or one only the registry knows, like one
      // of an integration that is not loaded right now.
      return [
        ...new Set([
          ...Object.keys(hass.states),
          ...Object.keys(hass.entities),
        ]),
      ];
    case "device":
      return Object.keys(hass.devices);
    case "area":
      return Object.keys(hass.areas);
    default:
      return [...(names[kind]?.keys() ?? [])];
  }
};

export type PickableKind = (typeof PICKABLE_KINDS)[number];

/**
 * What of a kind can go on the list: everything Home Assistant knows of it
 * that is not on the list yet, sorted by name. What only carries the label
 * is offered too: on the list, it stays out once the label comes off.
 */
export const candidatesOf = (
  kind: PickableKind,
  answer: SpookExclusionsAnswer,
  hass: HomeAssistant,
  names: Names,
): Candidate[] => {
  const listed = new Set(answer.excluded[LIST_KEYS[kind]]);
  return idsOf(kind, hass, names)
    .filter((id) => !listed.has(id))
    .map((id) => toCandidate(kind, id, hass, names))
    .sort((a, b) => a.name.localeCompare(b.name, hass.language));
};

/** Whether an entity is one Spook's rules report on, offered first. */
export const isReported = (entityId: string): boolean =>
  REPORTED_DOMAINS.includes(entityId.split(".", 1)[0]!);

/**
 * Where in Home Assistant a device or an area is: its own page, with the
 * pencil, where the label comes off too. An entity has no page: it gets its
 * settings in the more info dialog. The rest has no page to go to.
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

/** Whether a thing of this kind can be opened in Home Assistant from here. */
export const opens = (kind: ExcludedKind): boolean =>
  kind === "area" || kind === "device" || kind === "entity";

/** Settings, Labels, where Home Assistant manages its labels. */
export const LABELS_PATH = "/config/labels";

/**
 * How many of these rules a thing of each kind on the list reaches: the
 * rules that say the kind keeps things out of them. A floor reaches every
 * rule about what is in it, an area every rule about its entities.
 */
export const reachOf = (
  rules: readonly SpookRule[],
): Record<ExcludedKind, number> =>
  Object.fromEntries(
    EXCLUDED_KINDS.map((kind) => [
      kind,
      rules.filter((rule) => rule.excluded_by.includes(kind)).length,
    ]),
  ) as Record<ExcludedKind, number>;

/** What a repair calls the thing it is about, for its "keep out" button. */
export interface OwnerName {
  name: string;
  /** Whether the name is an ID, shown as the ID it is. */
  raw: boolean;
}

/**
 * The name of what an issue is about, the way Home Assistant shows it, or
 * its ID when it has none, like an alert or an automation without `id`.
 * A dashboard resource goes by its URL, the folder straight in `www` by
 * what `root` says.
 */
export const ownerName = (
  owner: SpookIssueOwner,
  hass: HomeAssistant,
  names: Names,
  root: string,
): OwnerName => {
  switch (owner.kind) {
    case "www_folder":
      return owner.thing_id === "."
        ? { name: root, raw: false }
        : { name: owner.thing_id, raw: true };
    case "dashboard_resource":
      return {
        name: owner.thing_id.split("|").slice(1).join("|") || owner.thing_id,
        raw: true,
      };
    default: {
      const { name, raw } = describe(owner.kind, owner.thing_id, hass, names);
      return { name, raw };
    }
  }
};
