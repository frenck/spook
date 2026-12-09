/**
 * What the camera wall hands Home Assistant: every camera, grouped by floor
 * or area, with what its own device detects shown on it.
 *
 * Core cards only. A camera is a picture glance card: a still image that
 * refreshes, its name, and an icon for each of its detection sensors that
 * lights up while it detects. A camera with activity also shows big and
 * live in a section at the top, which is there only while something is
 * going on. Card visibility does that, live in the browser: the strategy is
 * a snapshot of the home, and is made again when a camera, a device, an
 * area or a floor changes.
 *
 * Loaded when a camera wall opens, in the chunk of `wall.ts`.
 */
import type { HomeAssistant } from "@spook/shared/hass";
import {
  DEFAULT_DETECTION_CLASSES,
  DEFAULT_MAX_COLUMNS,
  type CameraWallConfig,
} from "./config";
import type { CameraWallLocalize } from "./strings";

type Card = { type: string } & Record<string, unknown>;

interface Section {
  type: "grid";
  column_span?: number;
  background?: { color: string };
  visibility?: Condition[];
  cards: Card[];
}

type Condition = Record<string, unknown>;

/** A camera on the wall, and what marks activity on it. */
export interface Camera {
  entityId: string;
  name: string;
  /** The binary sensors of its device that mark activity, in order. */
  sensors: string[];
  areaId?: string;
  floorId?: string;
}

interface Group {
  /** An area or floor ID, or `""` for the cameras without one. */
  id: string;
  name?: string;
  icon?: string;
  cameras: Camera[];
}

/**
 * The cameras to show. The chosen ones in the order they were chosen, or
 * every camera that is not hidden, by name.
 */
export const findCameras = (
  hass: HomeAssistant,
  config: CameraWallConfig,
): Camera[] => {
  const detectionClasses =
    config.detection_classes ?? DEFAULT_DETECTION_CLASSES;
  const sensorsByDevice = detectionSensorsByDevice(hass, detectionClasses);

  const chosen = config.cameras?.length ? config.cameras : undefined;
  const entityIds = chosen
    ? chosen.filter((entityId) => entityId in hass.states)
    : Object.keys(hass.states).filter(
        (entityId) =>
          entityId.startsWith("camera.") && !isTuckedAway(hass, entityId),
      );

  const cameras = entityIds.map((entityId): Camera => {
    const entry = hass.entities[entityId];
    const device = entry?.device_id ? hass.devices[entry.device_id] : undefined;
    // A device that is part of another sits where that one sits, the way
    // Home Assistant counts it. The same as `deviceAreaId` of the cards,
    // written out here: importing it would share a file with the bundle.
    const parent = device?.parent_device_id
      ? hass.devices[device.parent_device_id]
      : undefined;
    const areaId =
      entry?.area_id ?? device?.area_id ?? parent?.area_id ?? undefined;
    const area = areaId ? hass.areas[areaId] : undefined;

    return {
      entityId,
      name: friendlyName(hass, entityId),
      sensors: entry?.device_id
        ? (sensorsByDevice.get(entry.device_id) ?? [])
        : [],
      areaId: area?.area_id,
      floorId: area?.floor_id ?? undefined,
    };
  });

  if (!chosen) {
    cameras.sort((one, other) => one.name.localeCompare(other.name));
  }

  return cameras;
};

/** Hidden, or a camera an integration files under configuration. */
const isTuckedAway = (hass: HomeAssistant, entityId: string): boolean => {
  const entry = hass.entities[entityId];
  return Boolean(entry?.hidden || entry?.entity_category);
};

const friendlyName = (hass: HomeAssistant, entityId: string): string => {
  const name = hass.states[entityId]?.attributes.friendly_name;
  return typeof name === "string" && name ? name : entityId;
};

/**
 * The binary sensors that mark activity, per device: in the order of the
 * device classes asked for, so a person detected comes before motion when
 * somebody lists occupancy first. Hidden ones stay out.
 */
const detectionSensorsByDevice = (
  hass: HomeAssistant,
  detectionClasses: string[],
): Map<string, string[]> => {
  const found = new Map<string, { entityId: string; rank: number }[]>();

  for (const entry of Object.values(hass.entities)) {
    if (
      !entry.device_id ||
      entry.hidden ||
      !entry.entity_id.startsWith("binary_sensor.")
    ) {
      continue;
    }

    const deviceClass = hass.states[entry.entity_id]?.attributes.device_class;
    const rank = detectionClasses.indexOf(String(deviceClass));
    if (rank === -1) {
      continue;
    }

    const sensors = found.get(entry.device_id) ?? [];
    sensors.push({ entityId: entry.entity_id, rank });
    found.set(entry.device_id, sensors);
  }

  return new Map(
    [...found].map(([deviceId, sensors]) => [
      deviceId,
      sensors
        .sort(
          (one, other) =>
            one.rank - other.rank || one.entityId.localeCompare(other.entityId),
        )
        .map(({ entityId }) => entityId),
    ]),
  );
};

/**
 * The cameras per floor or area, in the order somebody sorted those in
 * Home Assistant, the cameras without one last. Chosen cameras keep their
 * own order: a group comes where its first camera was chosen.
 */
export const groupCameras = (
  hass: HomeAssistant,
  config: CameraWallConfig,
  cameras: Camera[],
): Group[] => {
  const groupBy = config.group_by ?? "area";
  if (groupBy === "none") {
    return cameras.length ? [{ id: "", cameras }] : [];
  }

  const groups = new Map<string, Group>();
  for (const camera of cameras) {
    const id = (groupBy === "floor" ? camera.floorId : camera.areaId) ?? "";
    const place = groupBy === "floor" ? hass.floors[id] : hass.areas[id];
    const group = groups.get(id) ?? {
      id,
      name: place?.name,
      icon: place?.icon ?? undefined,
      cameras: [],
    };
    group.cameras.push(camera);
    groups.set(id, group);
  }

  const list = [...groups.values()];
  if (config.cameras?.length) {
    return list;
  }

  const order = Object.keys(groupBy === "floor" ? hass.floors : hass.areas);
  const position = (group: Group) =>
    group.id ? order.indexOf(group.id) : order.length;

  return list.sort((one, other) => position(one) - position(other));
};

/** On while any of these sensors detects. */
const activityCondition = (sensors: string[]): Condition => ({
  condition: "or",
  conditions: sensors.map((entity) => ({
    condition: "state",
    entity,
    state: "on",
  })),
});

const cameraCard = (config: CameraWallConfig, camera: Camera): Card => {
  const card: Card = {
    type: "picture-glance",
    title: camera.name,
    camera_image: camera.entityId,
    camera_view: config.camera_view ?? "auto",
    // A tap opens the camera itself, which plays it live.
    entity: camera.entityId,
    entities: camera.sensors.map((entity) => ({ entity })),
    aspect_ratio: "16:9",
    fit_mode: "cover",
    grid_options: { columns: 12 },
  };

  if (config.hide_unavailable) {
    card.visibility = [
      { condition: "state", entity: camera.entityId, state_not: "unavailable" },
    ];
  }

  return card;
};

/**
 * A section as wide as it has cameras, up to the columns of the view. On a
 * phone Home Assistant narrows it to one column, and each camera takes the
 * whole width.
 */
const groupSection = (
  config: CameraWallConfig,
  group: Group,
  localize: CameraWallLocalize,
  maxColumns: number,
): Section => {
  const heading: Card[] =
    (config.group_by ?? "area") === "none"
      ? []
      : [
          {
            type: "heading",
            heading: group.name ?? localize("no_place"),
            ...(group.icon ? { icon: group.icon } : {}),
          },
        ];

  return {
    type: "grid",
    column_span: Math.min(group.cameras.length, maxColumns),
    cards: [
      ...heading,
      ...group.cameras.map((camera) => cameraCard(config, camera)),
    ],
  };
};

/**
 * The cameras with activity, big and live, at the top. The whole section
 * is there only while any of them detects, and in each camera only while
 * its own sensors do. A card that is not shown is taken out of the page,
 * so a stream stops when the activity does.
 */
const activitySection = (
  config: CameraWallConfig,
  cameras: Camera[],
  localize: CameraWallLocalize,
  maxColumns: number,
): Section | undefined => {
  const watched = cameras.filter((camera) => camera.sensors.length);
  if (!watched.length) {
    return undefined;
  }

  const cards = watched.map((camera) => {
    const card = cameraCard(config, camera);
    // Added to what the card has, so an unavailable camera that is hidden
    // on the wall stays hidden up here too.
    const visibility = (card.visibility as Condition[] | undefined) ?? [];

    return {
      ...card,
      camera_view: "live",
      grid_options: { columns: "full" },
      visibility: [...visibility, activityCondition(camera.sensors)],
    };
  });

  // With unavailable cameras hidden, the section asks what its cards ask:
  // a hidden camera that detects would leave it a heading and nothing else.
  const visibility: Condition = config.hide_unavailable
    ? {
        condition: "or",
        conditions: cards.map((card) => ({
          condition: "and",
          conditions: card.visibility,
        })),
      }
    : activityCondition(watched.flatMap((camera) => camera.sensors));

  return {
    type: "grid",
    column_span: Math.min(2, maxColumns),
    background: { color: "red" },
    visibility: [visibility],
    cards: [
      {
        type: "heading",
        heading: localize("activity"),
        icon: "mdi:motion-sensor",
      },
      ...cards,
    ],
  };
};

/** What the detection sensors did the last day, newest first. */
const eventsSection = (
  cameras: Camera[],
  localize: CameraWallLocalize,
  maxColumns: number,
): Section | undefined => {
  const sensors = cameras.flatMap((camera) => camera.sensors);
  if (!sensors.length) {
    return undefined;
  }

  return {
    type: "grid",
    column_span: Math.min(2, maxColumns),
    cards: [
      { type: "heading", heading: localize("events"), icon: "mdi:history" },
      {
        type: "logbook",
        target: { entity_id: sensors },
        hours_to_show: 24,
        grid_options: { columns: "full" },
      },
    ],
  };
};

const emptySection = (localize: CameraWallLocalize): Section => ({
  type: "grid",
  cards: [{ type: "markdown", content: localize("no_cameras") }],
});

export const cameraWallLayout = (
  config: CameraWallConfig,
  hass: HomeAssistant,
  localize: CameraWallLocalize,
) => {
  const maxColumns = config.max_columns ?? DEFAULT_MAX_COLUMNS;
  const cameras = findCameras(hass, config);
  const groups = groupCameras(hass, config, cameras);

  const sections: Section[] = groups.length
    ? groups.map((group) => groupSection(config, group, localize, maxColumns))
    : [emptySection(localize)];

  if (config.promote_activity ?? true) {
    const activity = activitySection(config, cameras, localize, maxColumns);
    if (activity) {
      sections.unshift(activity);
    }
  }

  if (config.show_events ?? true) {
    const events = eventsSection(cameras, localize, maxColumns);
    if (events) {
      sections.push(events);
    }
  }

  return {
    views: [
      {
        title: localize("title"),
        path: "cameras",
        type: "sections",
        max_columns: maxColumns,
        dense_section_placement: true,
        sections,
      },
    ],
  };
};
