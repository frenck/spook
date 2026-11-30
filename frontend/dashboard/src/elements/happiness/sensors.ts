/**
 * Spook's happiness, read from its sensors.
 *
 * The sensors are found by what Spook gave them, never by their entity ID:
 * somebody can rename `sensor.spook_happiness` to anything. The entity
 * registry tells the frontend which integration an entity is of, and the
 * key its name is translated by. Those stay what Spook made them.
 */
import type { HassEntity, HomeAssistant } from "@spook/shared/hass";

/** The lenses, in the order Spook's model has them. */
export const LENSES = [
  "configuration",
  "reliable",
  "up_to_date",
  "recoverable",
  "secure",
  "system",
] as const;

export type Lens = (typeof LENSES)[number];

/** The moods, as the mood sensor says them, best to worst. */
const MOODS = ["over_the_moon", "happy", "okay", "uneasy", "spooked"] as const;

type Mood = (typeof MOODS)[number];

/** The faces in design/spook/spook.css that go with each mood. */
const FACES: Record<Mood, string> = {
  over_the_moon: "over-the-moon",
  happy: "happy",
  okay: "content",
  uneasy: "uneasy",
  spooked: "spooked",
};

/** The face while Spook is still getting to know the home. */
export const LOOKING_FACE = "looking";

/** The face for a home where nothing counts: no mood, no reason to worry. */
const NOTHING_TO_SCORE_FACE = FACES.okay;

/**
 * Where each mood starts, from `_MOODS` in Spook's
 * `happiness/model.py`. Only for a home where somebody disabled the mood
 * sensor: the ghost still needs a face, and the mood follows the number.
 */
const MOOD_FROM: [number, Mood][] = [
  [95, "over_the_moon"],
  [85, "happy"],
  [75, "okay"],
  [60, "uneasy"],
];

const PLATFORM = "spook";

const MOOD_KEY = "happiness_mood";

const lensKey = (lens: Lens) => `happiness_${lens}`;

/** The entity IDs of the sensors, as far as they are there. */
export interface HappinessSensors {
  happiness?: string;
  mood?: string;
  lenses: Partial<Record<Lens, string>>;
}

/**
 * Whether Spook has had a look at the home. Until then the sensors carry
 * no attributes. After, the happiness sensor and the lenses say which model
 * they scored by, even when nothing counted and there is no number.
 */
const hasLooked = (stateObj: HassEntity | undefined): boolean =>
  stateObj !== undefined &&
  stateObj.state !== "unavailable" &&
  stateObj.attributes.model_version !== undefined;

const found = new WeakMap<HomeAssistant["entities"], HappinessSensors>();

/**
 * Finds Spook's happiness sensors. A disabled one is not in the registry
 * the frontend gets, so it is not found.
 *
 * The happiness sensor itself has no translation key: it is named after its
 * device. So it is the one sensor of Spook without one, on the device the
 * mood and the lenses are on. With all of those disabled, it is the one
 * without a key that says which model it scores by, which only Spook's
 * happiness does. That is in its state, and only once Spook has looked.
 */
export const findSensors = (hass: HomeAssistant): HappinessSensors => {
  // Asked on every state change in the house, and the registry only
  // changes when an entity does.
  const cached = found.get(hass.entities);
  if (cached) {
    return cached;
  }

  const sensors: HappinessSensors = { lenses: {} };
  const devices = new Set<string>();
  const spooks = Object.values(hass.entities).filter(
    (entry) =>
      entry.platform === PLATFORM && entry.entity_id.startsWith("sensor."),
  );

  for (const entry of spooks) {
    const lens = LENSES.find((key) => lensKey(key) === entry.translation_key);
    if (lens) {
      sensors.lenses[lens] = entry.entity_id;
    } else if (entry.translation_key === MOOD_KEY) {
      sensors.mood = entry.entity_id;
    } else {
      continue;
    }

    if (entry.device_id) {
      devices.add(entry.device_id);
    }
  }

  const keyless = spooks.filter((entry) => !entry.translation_key);
  sensors.happiness = devices.size
    ? keyless.find(
        (entry) =>
          entry.device_id !== undefined && devices.has(entry.device_id),
      )?.entity_id
    : keyless.find((entry) => hasLooked(hass.states[entry.entity_id]))
        ?.entity_id;

  // Not found by its state yet: asked again on the next one, rather than
  // remembered until the registry changes.
  if (devices.size || sensors.happiness) {
    found.set(hass.entities, sensors);
  }
  return sensors;
};

/** One lens, as a row of the card. */
export interface LensReading {
  lens: Lens;
  stateObj: HassEntity;
  /** Unknown when nothing in the lens counts. */
  score?: number;
  /** How many of its checks fail. */
  failed: number;
}

export interface HappinessReading {
  /**
   * `missing`: no sensor of Spook's happiness is there at all. `looking`:
   * they are, and Spook has not settled on a number yet, like right after a
   * start. `known`: Spook has looked. Mostly there is a number, or at
   * least a mood, but a home where nothing counts has neither.
   */
  status: "missing" | "looking" | "known";
  happiness?: HassEntity;
  mood?: HassEntity;
  /**
   * What selecting the number opens: the happiness sensor, or the mood
   * without it. Also while there is no number to show, still looking or
   * with nothing that counts: its history is there all the same.
   */
  moreInfo?: HassEntity;
  /** The face the ghost wears. */
  face: string;
  lenses: LensReading[];
}

const numberOf = (stateObj: HassEntity | undefined): number | undefined => {
  if (!stateObj) {
    return undefined;
  }

  const value = Number.parseFloat(stateObj.state);
  return Number.isFinite(value) ? value : undefined;
};

const isMood = (state: string | undefined): state is Mood =>
  (MOODS as readonly (string | undefined)[]).includes(state);

const moodOf = (
  mood: HassEntity | undefined,
  number: number | undefined,
): Mood | undefined => {
  if (isMood(mood?.state)) {
    return mood.state;
  }
  if (number === undefined) {
    return undefined;
  }

  return MOOD_FROM.find(([from]) => number >= from)?.[1] ?? "spooked";
};

/** What the sensors say right now. */
export const readHappiness = (hass: HomeAssistant): HappinessReading => {
  const sensors = findSensors(hass);
  const happiness = sensors.happiness
    ? hass.states[sensors.happiness]
    : undefined;
  const mood = sensors.mood ? hass.states[sensors.mood] : undefined;

  const rows: LensReading[] = [];
  for (const lens of LENSES) {
    const entityId = sensors.lenses[lens];
    const stateObj = entityId ? hass.states[entityId] : undefined;
    if (!stateObj) {
      continue;
    }

    const failed = stateObj.attributes.failed;
    rows.push({
      lens,
      stateObj,
      score: numberOf(stateObj),
      failed: Array.isArray(failed) ? failed.length : 0,
    });
  }

  if (!happiness && !mood && !rows.length) {
    return { status: "missing", face: LOOKING_FACE, lenses: [] };
  }

  const known = moodOf(mood, numberOf(happiness));
  const looked =
    known !== undefined ||
    hasLooked(happiness) ||
    rows.some((row) => hasLooked(row.stateObj));

  // Unknown until the home settled after a start, and unavailable while
  // Spook reloads, after which it looks again. Unknown after a look too,
  // when nothing counts: that is no reason to keep looking.
  const moreInfo =
    happiness && happiness.state !== "unavailable"
      ? happiness
      : (mood ?? happiness);

  if (!looked) {
    return {
      status: "looking",
      happiness,
      mood,
      moreInfo,
      face: LOOKING_FACE,
      lenses: [],
    };
  }

  // One of the two can be without a word for a moment, while the other
  // has one: a sensor that was just enabled again. Left out, rather than
  // shown as "Unavailable" next to a number.
  return {
    status: "known",
    happiness: numberOf(happiness) === undefined ? undefined : happiness,
    mood: isMood(mood?.state) ? mood : undefined,
    moreInfo,
    face: known ? FACES[known] : NOTHING_TO_SCORE_FACE,
    lenses: rows,
  };
};

/** The name of a lens, the way Spook translated it for its sensor. */
export const lensName = (hass: HomeAssistant, row: LensReading): string =>
  hass.localize(`component.spook.entity.sensor.${lensKey(row.lens)}.name`) ||
  hass.formatEntityName(row.stateObj);
