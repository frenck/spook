/**
 * A Home Assistant with Spook's happiness sensors in it, for the happiness
 * card and badge. Renamed on purpose: the elements must not go by ID.
 */
import { vi } from "vitest";
import type {
  HassEntity,
  HassEntityRegistryEntry,
  HomeAssistant,
} from "@spook/shared/hass";
import { fakeHass } from "../../shared/tests/fake-hass";

export const DEVICE = "happiness_device";

export const HAPPINESS = "sensor.how_happy";
export const MOOD = "sensor.how_spook_feels";
export const lensId = (lens: string) => `sensor.lens_${lens}`;

const LONG_AGO = "2026-11-01T08:00:00+00:00";

const LENS_ICONS: Record<string, string> = {
  configuration: "mdi:cog",
  reliable: "mdi:heart-pulse",
  up_to_date: "mdi:update",
  recoverable: "mdi:backup-restore",
  secure: "mdi:shield-lock",
  system: "mdi:server",
};

export const state = (
  entityId: string,
  value: string,
  attributes: Record<string, unknown> = {},
): HassEntity => ({
  entity_id: entityId,
  state: value,
  attributes,
  last_changed: LONG_AGO,
  last_updated: LONG_AGO,
});

export interface Home {
  happiness?: string;
  mood?: string;
  /** The score of each lens, by its key. Unknown when left out. */
  lenses?: Record<string, string>;
  /** The failed checks of each lens, by its key. */
  failed?: Record<string, string[]>;
  /** Sensors somebody disabled: not in the registry, no state. */
  disabled?: string[];
  /**
   * Whether Spook has looked at the home, so the sensors carry what they
   * are made of. By default, when there is a number or a mood.
   */
  looked?: boolean;
}

const SAID = (value: string | undefined) =>
  value !== undefined && value !== "unknown" && value !== "unavailable";

export const registry = (disabled: string[] = []): HassEntityRegistryEntry[] =>
  [
    { entity_id: HAPPINESS, platform: "spook", device_id: DEVICE },
    {
      entity_id: MOOD,
      platform: "spook",
      device_id: DEVICE,
      translation_key: "happiness_mood",
    },
    ...Object.keys(LENS_ICONS).map((lens) => ({
      entity_id: lensId(lens),
      platform: "spook",
      device_id: DEVICE,
      translation_key: `happiness_${lens}`,
    })),
    // Another sensor of Spook without a translation key, on its own device.
    { entity_id: "sensor.other_spook", platform: "spook", device_id: "other" },
    // Somebody else's sensor that happens to use the same translation key.
    {
      entity_id: "sensor.not_spook",
      platform: "other",
      device_id: DEVICE,
      translation_key: "happiness_mood",
    },
  ].filter((entry) => !disabled.includes(entry.entity_id));

export const homeStates = ({
  happiness = "unknown",
  mood = "unknown",
  lenses = {},
  failed = {},
  disabled = [],
  looked = SAID(happiness) || SAID(mood),
}: Home = {}): HassEntity[] => {
  const madeOf = looked ? { model_version: 1 } : {};
  return [
    state(HAPPINESS, happiness, {
      unit_of_measurement: "%",
      icon: "mdi:ghost",
      ...madeOf,
    }),
    state(MOOD, mood),
    ...Object.entries(LENS_ICONS).map(([lens, icon]) =>
      state(lensId(lens), lenses[lens] ?? "unknown", {
        unit_of_measurement: "%",
        icon,
        ...madeOf,
        ...(failed[lens] ? { failed: failed[lens] } : {}),
      }),
    ),
    state("sensor.other_spook", "12"),
  ].filter((item) => !disabled.includes(item.entity_id));
};

export const happinessHass = (home: Home = {}): HomeAssistant => {
  const hass: HomeAssistant = fakeHass({
    user: { id: "abc", name: "Someone", is_admin: false },
    states: Object.fromEntries(
      homeStates(home).map((item) => [item.entity_id, item]),
    ),
    entities: Object.fromEntries(
      registry(home.disabled).map((item) => [item.entity_id, item]),
    ),
    localize: vi.fn((key: string, values?: Record<string, unknown>) =>
      values ? `<${key} ${JSON.stringify(values)}>` : `<${key}>`,
    ),
    formatEntityState: vi.fn((stateObj: HassEntity) =>
      stateObj.attributes.unit_of_measurement
        ? `${stateObj.state} %`
        : `[${stateObj.state}]`,
    ),
    loadBackendTranslation: vi.fn(async () => hass.localize),
  });
  return hass;
};

/** A happy home, with two lenses that have something to look at. */
export const HAPPY_HOME: Home = {
  happiness: "88",
  mood: "happy",
  lenses: {
    configuration: "80",
    reliable: "100",
    up_to_date: "100",
    recoverable: "50",
    secure: "100",
    system: "100",
  },
  failed: {
    configuration: ["unknown_entity_references", "unknown_area_references"],
    recoverable: ["backup_automatic"],
  },
};

/** A new `hass`, as the frontend hands one out, for this home. */
export const withHome = (hass: HomeAssistant, home: Home): HomeAssistant => ({
  ...hass,
  states: Object.fromEntries(
    homeStates(home).map((item) => [item.entity_id, item]),
  ),
});
