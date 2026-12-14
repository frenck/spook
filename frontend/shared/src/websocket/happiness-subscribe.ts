/**
 * `spook/happiness/subscribe`: follows Spook's happiness with the home.
 * Administrators only: its checks tell whether a password leaked or Docker
 * is open to the network.
 *
 * Every event holds the whole happiness, the first one too, so one event on
 * its own is always the full picture. Right after a start there is no word
 * yet, and `happiness` is null until the home settled. When Spook unloads,
 * a last event says so, and the subscription ends: subscribe again once it
 * is back.
 *
 * The unions below are the values of the enums in
 * `custom_components/spook/happiness/`. A newer Spook can send a value an
 * older frontend does not know yet, so read them with a fallback.
 */
import type { HomeAssistant } from "../hass";

/** One way of looking at the home, with a score of its own. `Lens`. */
export type HappinessLens =
  | "configuration"
  | "reliable"
  | "up_to_date"
  | "recoverable"
  | "secure"
  | "system";

/** A part of the configuration lens. `Part`. */
export type HappinessPart = "automations" | "dashboards" | "helpers";

/**
 * Where a check stands. `CheckState`. Only `passed` and `failed` count in
 * a score.
 */
export type HappinessCheckState =
  | "passed"
  | "failed"
  | "off"
  | "ignored"
  | "could_not_look"
  | "nothing_to_look_at";

/** How Spook feels about the number, from the top down. `Mood`. */
export type HappinessMood =
  "over_the_moon" | "happy" | "okay" | "uneasy" | "spooked";

/**
 * How many scored checks are in each state, plus the findings ignored.
 * Noticed checks are never in here.
 */
export interface HappinessCounts {
  checks_passed: number;
  checks_failed: number;
  checks_off: number;
  checks_ignored: number;
  checks_could_not_look: number;
  checks_nothing_to_look_at: number;
  findings_ignored: number;
}

/** A finding that holds the number below the total. */
export interface HappinessCap {
  value: number;
  /** The key of the check that holds it there. */
  check: string;
}

/** The score of one lens, and what it is made of. */
export interface HappinessLensResult {
  /** Rounded down, so 100 means every counting check passed. Null when nothing in it counts. */
  score: number | null;
  counts: HappinessCounts;
  /** Sorted keys of the scored checks that failed. */
  failing: string[];
  /** Sorted keys of the noticed checks that found something. */
  noticed: string[];
  /** The score of each part. Only the configuration lens has parts: empty for the others. */
  parts: Partial<Record<HappinessPart, number | null>>;
}

/** Where one check of the catalogue stands. */
export interface HappinessCheck {
  lens: HappinessLens;
  /** Only checks of the configuration lens have a part. */
  part: HappinessPart | null;
  /** 0 for a noticed check, which is listed and never counted. */
  weight: number;
  noticed: boolean;
  /** Whether the check is one of Spook's own rules. */
  spook_rule: boolean;
  /**
   * Whether `spook/happiness/update` can switch it off, and on again. Not
   * there from a Spook that cannot.
   */
  can_switch_off?: boolean;
  /**
   * The cap the check holds the number at when it fails. Null for Home
   * Assistant's age, which has a ladder of them: the cap of the happiness
   * says which one bites.
   */
  cap: number | null;
  state: HappinessCheckState;
  /**
   * 1 for a pass, what it kept from 0 up to 1 for a fail, and null when it
   * does not count. A float, as JSON has no fractions: for showing, not
   * for sums.
   */
  credit: number | null;
  findings_ignored: number;
  /**
   * How much the number goes up when this check alone passes, its cap
   * lifted with it. Worked out by the model, caps and rounding in. Only for
   * a check that fails and counts, null otherwise. It can be 0: a small
   * check in a full lens, or one under another check's cap.
   */
  gain: number | null;
  /**
   * How many findings are there and do not count yet: each gets the hours
   * of "Counts after" first. Shown right away, never in the number. 0 from
   * a Spook that does not send it.
   */
  waiting?: number;
  /**
   * When the first of those starts to count, ISO 8601. Null without any,
   * and for the one thing of fewer than five that never counts on its own.
   */
  counts_at?: string | null;
}

/** Everything Spook's happiness model works out. */
export interface SpookHappiness {
  /** Bumped whenever the number can move in a home where nothing changed. */
  model_version: number;
  /** What a cap leaves of the total. Null, like the mood, when nothing counts. */
  number: number | null;
  /** The sum of the lenses before any cap, rounded down. */
  total: number | null;
  mood: HappinessMood | null;
  /** Only when it bites: a cap at or above the total is not here. */
  cap: HappinessCap | null;
  counts: HappinessCounts;
  /** Sorted keys of the noticed checks that found something, in any lens. */
  noticed: string[];
  lenses: Record<HappinessLens, HappinessLensResult>;
  /** Every check of the catalogue, by its key, in catalogue order. */
  checks: Record<string, HappinessCheck>;
}

/** An event with the happiness, or null while there is no word yet. */
export interface SpookHappinessUpdate {
  happiness: SpookHappiness | null;
}

/** The last event, when Spook unloads. */
export interface SpookHappinessNotLoaded {
  not_loaded: true;
}

/** An event of the subscription. */
export type SpookHappinessEvent =
  SpookHappinessUpdate | SpookHappinessNotLoaded;

/** Whether this is the event that says Spook unloaded. */
export const isHappinessNotLoaded = (
  event: SpookHappinessEvent,
): event is SpookHappinessNotLoaded => "not_loaded" in event;

/**
 * Calls back on every event, and resolves with what stops it once Home
 * Assistant answered.
 *
 * Not sent again by itself after a reconnect, for the same reason as the
 * held automations: whoever subscribes listens for the connection to be
 * `ready` and subscribes again.
 */
export const subscribeSpookHappiness = (
  hass: HomeAssistant,
  callback: (event: SpookHappinessEvent) => void,
): Promise<() => Promise<void>> =>
  hass.connection.subscribeMessage<SpookHappinessEvent>(
    callback,
    { type: "spook/happiness/subscribe" },
    { resubscribe: false },
  );
