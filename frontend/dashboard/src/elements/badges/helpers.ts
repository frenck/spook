/**
 * What the badges card borrows from the frontend: the factory that makes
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
