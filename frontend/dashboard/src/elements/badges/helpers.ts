/**
 * What the badges card and its editor share: the shape of the card's
 * config, and what they borrow from the frontend: the factory that makes
 * any badge, and what reads a badge's visibility conditions.
 *
 * Both come from `window.loadCardHelpers()`, the helpers the frontend hands
 * to custom cards. It is not in the developer docs, but it has been there
 * since 2020 and every card that holds other cards uses it.
 * `createBadgeElement` is in it from the start. `subscribeVisibility` came
 * on 2026-11-30 (frontend pull request 56284), so an older Home Assistant
 * does not have it. See `src/panels/lovelace/custom-card-helpers.ts` in the
 * frontend.
 */
import type { HomeAssistant } from "@spook/shared/hass";

/** A badge as a dashboard writes it. Only what this card reads is typed. */
export interface BadgeConfig {
  type?: string;
  entity?: string;
  /** A list of conditions, or one written on its own. */
  visibility?: unknown;
  disabled?: boolean;
  [key: string]: unknown;
}

export const ALIGNMENTS = ["start", "center", "end"] as const;

type Alignment = (typeof ALIGNMENTS)[number];

export interface BadgesCardConfig {
  type: string;
  /**
   * The badges, written the way a view writes its own. An entity ID on its
   * own is the entity badge of that entity, like at the top of a view.
   */
  badges: (BadgeConfig | string)[];
  /** Where the row sits: `start` by default. */
  alignment?: Alignment;
}

/**
 * A badge as the card shows it, the way the frontend fills one in for a
 * view: `ensureBadgeConfig` in `src/data/lovelace/config/badge.ts`. An
 * entity ID on its own is an entity badge that shows its name too. A badge
 * without a type is an entity badge, without that default.
 */
export const asBadgeConfig = (badge: BadgeConfig | string): BadgeConfig => {
  if (typeof badge === "string") {
    return { type: "entity", entity: badge, show_name: true };
  }

  if (badge.type) {
    return badge;
  }

  // The type first, the way it is written, and set even over an empty one.
  const config: BadgeConfig = { type: "entity", ...badge };
  config.type = "entity";
  return config;
};

/**
 * The visibility conditions of a badge. One condition written on its own
 * counts, like the frontend's own badges take it: `dropInvalidConditions`
 * wraps it in a list.
 */
export const conditionsOf = (config: BadgeConfig): unknown[] => {
  const { visibility } = config;
  if (Array.isArray(visibility)) {
    return visibility;
  }

  return visibility && typeof visibility === "object" ? [visibility] : [];
};

/**
 * Throws on a config the card cannot show. The editor throws on the same,
 * so Home Assistant shows its code editor in place of the visual one.
 */
export const assertConfig = (config: BadgesCardConfig): void => {
  if (!config) {
    throw new Error("Invalid configuration");
  }
  if (!Array.isArray(config.badges)) {
    throw new Error("badges must be a list of badges");
  }
  for (const badge of config.badges) {
    if (
      typeof badge !== "string" &&
      (typeof badge !== "object" || badge === null || Array.isArray(badge))
    ) {
      throw new Error("Each badge is a badge config or an entity ID");
    }
  }
  if (
    config.alignment !== undefined &&
    !ALIGNMENTS.includes(config.alignment)
  ) {
    throw new Error("alignment must be start, center or end");
  }
};

const isPlainObject = (value: object): boolean => {
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

// Whether two configs are the same, value by value, to tell whether the
// badges changed. Not through JSON: it writes `.inf` and `-.inf` from YAML
// both as `null`, and anything written in their place can be mistaken for
// what a badge holds.
export const sameConfig = (one: unknown, other: unknown): boolean => {
  if (Object.is(one, other)) {
    return true;
  }

  if (Array.isArray(one) && Array.isArray(other)) {
    return (
      one.length === other.length &&
      one.every((item, index) => sameConfig(item, other[index]))
    );
  }

  if (
    typeof one !== "object" ||
    typeof other !== "object" ||
    one === null ||
    other === null ||
    Array.isArray(one) ||
    Array.isArray(other)
  ) {
    return false;
  }

  // YAML makes a date or a timestamp a `Date`, which has no keys to compare.
  if (one instanceof Date || other instanceof Date) {
    return (
      one instanceof Date &&
      other instanceof Date &&
      Object.is(one.getTime(), other.getTime())
    );
  }

  // Anything else that is no plain mapping is not compared by its keys:
  // taken as changed, which only makes the badges again.
  if (!isPlainObject(one) || !isPlainObject(other)) {
    return false;
  }

  const keys = Object.keys(one);
  return (
    keys.length === Object.keys(other).length &&
    keys.every(
      (key) =>
        Object.prototype.hasOwnProperty.call(other, key) &&
        sameConfig(
          (one as Record<string, unknown>)[key],
          (other as Record<string, unknown>)[key],
        ),
    )
  );
};

/** A badge element, as much of it as this card talks to. */
export interface BadgeElement extends HTMLElement {
  hass?: HomeAssistant;
  preview?: boolean;
  /** The badge keeps following while hidden, like Spook's own. */
  connectedWhileHidden?: boolean;
}

/** What core's conditions say: `unknown` until the backend answered. */
export type ConditionEvaluation = "visible" | "hidden" | "unknown";

export interface VisibilitySubscription {
  update(hass: HomeAssistant): void;
  unsubscribe(): void;
}

export interface CardHelpers {
  createBadgeElement(config: BadgeConfig): BadgeElement;
  subscribeVisibility?: (
    hass: HomeAssistant,
    conditions: unknown[],
    onChange: (result: ConditionEvaluation) => void,
    context?: { entity_id?: string },
  ) => VisibilitySubscription;
}

declare global {
  interface Window {
    loadCardHelpers?: () => Promise<CardHelpers>;
  }
}

let helpers: Promise<CardHelpers | undefined> | undefined;

/**
 * The card helpers, or nothing when this frontend has none that make
 * badges. Asked once: every badges card on the page shares the answer.
 *
 * Rejects when loading them failed, like a chunk that did not come in.
 * That is not kept: the next card that asks tries again.
 */
export const loadHelpers = (): Promise<CardHelpers | undefined> => {
  // Before Home Assistant 2027.1, the dashboard panel defines it when it
  // loads, not the page. Asked before that, the next card asks again.
  if (!window.loadCardHelpers) {
    return Promise.resolve(undefined);
  }

  helpers ??= window.loadCardHelpers().then(
    (loaded) =>
      typeof loaded?.createBadgeElement === "function" ? loaded : undefined,
    (error: unknown) => {
      helpers = undefined;
      throw error;
    },
  );

  return helpers;
};

/** For the tests: ask the frontend again. */
export const forgetHelpers = (): void => {
  helpers = undefined;
};
