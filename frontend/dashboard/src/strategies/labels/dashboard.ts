/**
 * What the labels dashboard is made of: one view, one section per label.
 *
 * In a chunk of its own, loaded the first time a labels dashboard opens.
 * It imports nothing the bundle has, only types: what it needs from the
 * bundle, Spook's strings, `labels.ts` hands it.
 *
 * Each section is Home Assistant's own `entities` section strategy, pointed
 * at the label. Home Assistant draws the tiles, groups them, and makes the
 * section again when the home changes. This file only decides which labels
 * get a section, in which order, and with which options.
 */
import type {
  HassEntityRegistryEntry,
  HomeAssistant,
  LocalizeFunc,
} from "@spook/shared/hass";

/** How the tiles of a label are grouped: Home Assistant's own choices. */
export const GROUP_BY = ["area", "floor", "type", "none"] as const;

export type GroupBy = (typeof GROUP_BY)[number];

/** What somebody can set. Every option can be left out. */
export interface LabelsDashboardConfig {
  type?: string;
  /** Only these labels, in this order. Empty or left out: every label. */
  labels?: string[];
  /** Labels left out, when every label is shown. */
  hidden_labels?: string[];
  /** Area when left out: a label is mostly about where things are. */
  group_by?: GroupBy;
  /** On when left out. A label nothing carries yet has nothing to show. */
  hide_empty?: boolean;
  /** Off when left out, like on Home Assistant's own dashboards. */
  include_config_and_diagnostic?: boolean;
}

/** A label, as the label registry hands it out. */
export interface Label {
  label_id: string;
  name: string;
  icon?: string | null;
  color?: string | null;
}

/** The section of one label, as Home Assistant expands it. */
interface LabelSection {
  strategy: {
    type: "entities";
    title: string;
    target: { label_id: string };
    entity_types: string[];
    group_by: GroupBy;
    include_config_and_diagnostic: boolean;
  };
  column_span?: number;
}

interface MarkdownSection {
  type: "grid";
  cards: { type: "markdown"; content: string }[];
}

/**
 * Asks Home Assistant for every label. Every user may: the label picker of
 * every user's frontend asks the same.
 */
export const fetchLabels = (hass: HomeAssistant): Promise<Label[]> =>
  hass.callWS<Label[]>({ type: "config/label_registry/list" });

// Counts up whenever a label is made, changed or removed. Nothing in `hass`
// changes with a label's name or icon, so this is how a dashboard that is
// open hears about it.
let labelChanges = 0;

// The count the dashboard was last made at.
let madeAt = 0;

const watched = new WeakSet<object>();

/**
 * Follows the label registry once per connection. Home Assistant lets every
 * user follow it, and its frontend does the same. The connection subscribes
 * again by itself after it was lost.
 */
const watchLabels = (hass: HomeAssistant): void => {
  if (watched.has(hass.connection)) {
    return;
  }
  watched.add(hass.connection);

  hass.connection
    .subscribeEvents(() => {
      labelChanges++;
    }, "label_registry_updated")
    .catch((error: unknown) => {
      watched.delete(hass.connection);
      console.error("Spook could not follow the labels", error);
    });
};

/**
 * Whether the dashboard needs making again: an entity, device or area got
 * a label or lost one, or a label changed.
 *
 * Home Assistant asks this on every new `hass`, which comes with every
 * state change. So a label renamed in a quiet home shows once anything in
 * it changes state. The sections themselves follow their entities, areas
 * and floors by themselves.
 */
export const shouldRegenerate = (
  oldHass: HomeAssistant,
  newHass: HomeAssistant,
): boolean =>
  oldHass.entities !== newHass.entities ||
  oldHass.devices !== newHass.devices ||
  oldHass.areas !== newHass.areas ||
  labelChanges !== madeAt;

/**
 * Every entity a label reaches, the way Home Assistant resolves a label in a
 * target: an entity that carries it, every entity of a device that carries
 * it, and every entity in an area that carries it. An entity in an area by
 * its device counts there, unless it was put in another area itself.
 */
export const labelledEntities = (
  hass: HomeAssistant,
  labelId: string,
): HassEntityRegistryEntry[] => {
  const devices = new Set(
    Object.values(hass.devices)
      .filter((device) => device.labels?.includes(labelId))
      .map((device) => device.id),
  );
  const areas = new Set(
    Object.values(hass.areas)
      .filter((area) => area.labels?.includes(labelId))
      .map((area) => area.area_id),
  );

  const areaOf = (entry: HassEntityRegistryEntry) =>
    entry.area_id ??
    (entry.device_id ? hass.devices[entry.device_id]?.area_id : undefined);

  return Object.values(hass.entities).filter((entry) => {
    if (entry.labels?.includes(labelId)) {
      return true;
    }

    if (entry.device_id && devices.has(entry.device_id)) {
      return true;
    }

    const area = areaOf(entry);
    return area !== undefined && area !== null && areas.has(area);
  });
};

/**
 * What the section of Home Assistant shows of those: no hidden entities,
 * and no configuration or diagnostic ones unless asked for, or unless they
 * carry the label themselves. The same rule as its `entities` section.
 */
const isShown = (
  entry: HassEntityRegistryEntry,
  labelId: string,
  includeConfigAndDiagnostic: boolean,
): boolean => {
  if (entry.hidden) {
    return false;
  }

  if (includeConfigAndDiagnostic || !entry.entity_category) {
    return true;
  }

  return entry.labels?.includes(labelId) ?? false;
};

const domainOf = (entityId: string): string =>
  entityId.slice(0, entityId.indexOf("."));

// Grouped by type, these come first, in the order of Home Assistant's areas
// dashboard. The rest follow alphabetically.
const DOMAIN_ORDER = [
  "light",
  "climate",
  "water_heater",
  "humidifier",
  "fan",
  "cover",
  "media_player",
  "alarm_control_panel",
  "lock",
  "camera",
  "scene",
  "script",
];

/** Domains in the order their groups show. */
export const sortDomains = (domains: Iterable<string>): string[] =>
  [...new Set(domains)].sort((first, second) => {
    const firstAt = DOMAIN_ORDER.indexOf(first);
    const secondAt = DOMAIN_ORDER.indexOf(second);

    if (firstAt !== -1 || secondAt !== -1) {
      if (firstAt === -1) return 1;
      if (secondAt === -1) return -1;
      return firstAt - secondAt;
    }

    return first.localeCompare(second);
  });

/**
 * The labels that get a section, in their order: the chosen ones as
 * chosen, or every label by name, minus the hidden ones. A chosen label
 * that was removed since is skipped.
 */
export const labelsToShow = (
  labels: Label[],
  config: LabelsDashboardConfig,
  language: string,
): Label[] => {
  const byId = new Map(labels.map((label) => [label.label_id, label]));

  if (config.labels?.length) {
    return config.labels
      .map((labelId) => byId.get(labelId))
      .filter((label): label is Label => label !== undefined);
  }

  const hidden = new Set(config.hidden_labels);
  return labels
    .filter((label) => !hidden.has(label.label_id))
    .sort((first, second) =>
      first.name.localeCompare(second.name, language, { sensitivity: "base" }),
    );
};

/**
 * The labels dashboard. Takes Spook's strings from the bundle: `localize`
 * with Spook's keys, the full ones.
 */
export const generateLabelsDashboard = async (
  config: LabelsDashboardConfig,
  hass: HomeAssistant,
  localize: LocalizeFunc,
  translationKey: (key: string) => string,
) => {
  watchLabels(hass);
  const changesSeen = labelChanges;
  const labels = await fetchLabels(hass);
  madeAt = changesSeen;

  const groupBy = config.group_by ?? "area";
  const hideEmpty = config.hide_empty ?? true;
  const includeConfigAndDiagnostic =
    config.include_config_and_diagnostic ?? false;

  // Every domain in the home: what a section of a label that reaches
  // nothing gets. Without any type at all, Home Assistant asks for a type
  // instead of saying there is nothing there.
  const everyDomain = sortDomains(Object.keys(hass.states).map(domainOf));

  const sections: (LabelSection | MarkdownSection)[] = [];

  for (const label of labelsToShow(labels, config, hass.language)) {
    const shown = labelledEntities(hass, label.label_id).filter((entry) =>
      isShown(entry, label.label_id, includeConfigAndDiagnostic),
    );

    if (hideEmpty && !shown.length) {
      continue;
    }

    sections.push({
      strategy: {
        type: "entities",
        title: label.name,
        target: { label_id: label.label_id },
        entity_types: shown.length
          ? sortDomains(shown.map((entry) => domainOf(entry.entity_id)))
          : everyDomain,
        group_by: groupBy,
        include_config_and_diagnostic: includeConfigAndDiagnostic,
      },
    });
  }

  if (!sections.length) {
    sections.push({
      type: "grid",
      cards: [
        {
          type: "markdown",
          content: localize(
            translationKey(
              labels.length
                ? "labels_dashboard.nothing_labelled"
                : "labels_dashboard.no_labels",
            ),
          ),
        },
      ],
    });
  }

  // Like Home Assistant's area pages: two or three columns, and one section
  // alone takes two, so its tiles do not squeeze into one narrow column.
  if (sections.length === 1) {
    sections[0] = { ...sections[0], column_span: 2 };
  }

  return {
    views: [
      {
        title: localize(translationKey("labels_dashboard.title")),
        path: "labels",
        type: "sections",
        max_columns: Math.min(Math.max(sections.length, 2), 3),
        sections,
      },
    ],
  };
};
