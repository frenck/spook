/**
 * `spook/exclusions/list`: what Spook keeps out of its rules, by its label
 * and by its own list. Administrators only.
 *
 * What carries the label, and what is on the list, is left out of Spook's
 * rules that are `excludable`. Listed is only what is excluded itself: an
 * entity in an excluded area, or of an excluded device, is left out too,
 * and not listed.
 *
 * Fails with `not_set_up` until Home Assistant started, like the rules
 * commands.
 */
import type { HomeAssistant } from "../hass";
import { callSpookCommand } from "./command";

/** What Spook's label keeps out, as `spook/exclusions/list` answers it. */
export interface SpookExclusions {
  /**
   * The ID of Spook's label, or null while it does not exist, like after
   * somebody removed it, and nothing carries it then. Spook does not make
   * it again by itself: `spook/exclusions/make_label` does.
   */
  label_id: string | null;
  /** The entity IDs of the entities that carry it. */
  entities: string[];
  /** The IDs of the devices that carry it. */
  devices: string[];
  /** The IDs of the areas that carry it. */
  areas: string[];
}

/**
 * What is on Spook's own exclusion list, by kind. Every ID on it, whether
 * or not anything has that ID right now. A removed label leaves it alone.
 */
export interface SpookExclusionList {
  /** Entity IDs, of entities with a registry entry or without one. */
  entities: string[];
  /** Device IDs. */
  devices: string[];
  /** Area IDs. */
  areas: string[];
  /** Floor IDs. A floor reaches its areas, and what is in them. */
  floors: string[];
  /** URL paths of dashboards, `lovelace` for the default one. */
  dashboards: string[];
  /** Config entry IDs, like those of helpers made in the UI. */
  config_entries: string[];
  /** Blueprints, as `domain:path`, like `automation:motion_light.yaml`. */
  blueprints: string[];
  /** Assist pipeline IDs. */
  assist_pipelines: string[];
  /** Label IDs, kept out of the rule about unused labels. */
  labels: string[];
  /** Notify services, by the `<name>` in `notify.<name>`. */
  notify_services: string[];
  /** Dashboard resources, as `type|target`, like `module|/local/card.js`. */
  dashboard_resources: string[];
  /** Folders straight in `www`, by their name. `.` is `www` itself. */
  www_folders: string[];
}

/**
 * What `spook/exclusions/list` answers, every list sorted: what carries
 * the label, and next to it, under `excluded`, Spook's own list.
 */
export interface SpookExclusionsAnswer extends SpookExclusions {
  excluded: SpookExclusionList;
}

/**
 * What Spook's own exclusion list can hold. Only an entity, a device and an
 * area carry the label, so only the list has the rest.
 */
export type SpookExclusionKind =
  | "entity"
  | "device"
  | "area"
  | "floor"
  | "dashboard"
  | "config_entry"
  | "blueprint"
  | "assist_pipeline"
  | "label"
  | "notify_service"
  | "dashboard_resource"
  | "www_folder";

export const fetchSpookExclusions = (
  hass: HomeAssistant,
): Promise<SpookExclusionsAnswer> =>
  callSpookCommand<SpookExclusionsAnswer>(hass, "spook/exclusions/list");
