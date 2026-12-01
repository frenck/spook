/**
 * Spook's own settings, followed live while a page shows them.
 *
 * `spook/settings/subscribe` sends every setting first, and again whenever
 * one changes: here, in another tab, or by another administrator. A change
 * goes through `spook/settings/update`, and shows what Home Assistant
 * answers, never what the page hoped for.
 */
import {
  isSettingsNotLoaded,
  subscribeSpookSettings,
  type SpookSettings,
} from "@spook/shared/websocket/settings-subscribe";
import { updateSpookSettings } from "@spook/shared/websocket/settings-update";
import { onScopeDispose, ref, shallowRef } from "vue";
import { useHass } from "../hass";
import { problemOf, RETRY_AFTER, type RulesProblem } from "./rules";

/** How long after the last change a number is saved: 35 is not a 3 first. */
export const SAVE_AFTER = 800;

export const useSpookSettings = () => {
  const hass = useHass();
  const settings = shallowRef<SpookSettings>();
  const problem = ref<RulesProblem>();
  const busy = ref(false);

  let stopped = false;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let unsubscribe: Promise<(() => Promise<void>) | undefined> | undefined;
  // Counts up for every subscription, so an event or an answer of an old
  // one that arrives late is recognised and ignored.
  let generation = 0;

  /** Let go of the subscription there is, if any. */
  const drop = () => {
    generation++;
    const ending = unsubscribe;
    unsubscribe = undefined;

    // One Spook ended itself, or one lost with the connection, cannot be
    // ended twice. Home Assistant says so, and that is fine.
    ending
      ?.then((stop) => stop?.())
      .catch(() => {
        // Nothing left to end.
      });
  };

  const retryLater = () => {
    clearTimeout(retryTimer);
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      subscribe();
    }, RETRY_AFTER);
  };

  const subscribe = () => {
    if (stopped) {
      return;
    }

    const current = ++generation;
    unsubscribe = subscribeSpookSettings(hass.value, (event) => {
      if (current !== generation) {
        return;
      }

      // Spook went, and the subscription with it.
      if (isSettingsNotLoaded(event)) {
        drop();
        problem.value = "not_loaded";
        retryLater();
        return;
      }

      settings.value = event.settings;
      problem.value = undefined;
    }).catch((error: unknown) => {
      if (current === generation) {
        unsubscribe = undefined;
        problem.value = problemOf(error);
        if (problem.value !== "failed") {
          retryLater();
        }
      }
      return undefined;
    });
  };

  onScopeDispose(() => {
    stopped = true;
    clearTimeout(retryTimer);
    drop();
  });

  subscribe();

  /**
   * Changes these settings. The page shows the answer. Throws when Home
   * Assistant refuses, and the settings stay as they were.
   */
  const update = async (changes: Partial<SpookSettings>): Promise<void> => {
    busy.value = true;
    try {
      const answer = await updateSpookSettings(hass.value, changes);
      settings.value = answer.settings;
    } finally {
      busy.value = false;
    }
  };

  return { settings, problem, busy, update };
};
