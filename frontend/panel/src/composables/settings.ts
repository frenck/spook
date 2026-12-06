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
import {
  inject,
  onScopeDispose,
  ref,
  shallowRef,
  type InjectionKey,
} from "vue";
import { useHass } from "../hass";
import { problemOf, RETRY_AFTER, type RulesProblem } from "./rules";

/**
 * How long after the last change a number is saved: ten steps of its
 * buttons are one save.
 */
export const SAVE_AFTER = 800;

// The saves of the page, one after the other. Outside any page: one that
// went still has its last save on the way, and the page opened again after
// it waits for that one.
let line: Promise<void> = Promise.resolve();

// What Spook holds, as far as any page knows. Outside any page: a page
// that went still has saves in line, and they compare with the newest word,
// also one another visit to the page heard.
//
// Every event is that word. The answer to a save is only while no page
// listens: one that listens hears the event of that very save, before its
// answer, and maybe a newer one after it, which the answer must not undo.
// A page that is open but does not listen, like while Spook reloads, hears
// neither, and the answer is all there is.
const known: Partial<SpookSettings> = {};

// How many pages have a subscription that delivers right now.
let listening = 0;

/** What Spook holds of one setting, by the newest word any page had. */
export const lastKnown = <Key extends keyof SpookSettings>(
  key: Key,
): SpookSettings[Key] | undefined => known[key];

/** Runs a save once every save before it is done, also one that failed. */
export const inLine = (save: () => Promise<void>): Promise<void> => {
  line = line.then(save, save);
  return line;
};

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
  // Counts every event. An answer to a change can reach the page after an
  // event that is newer than it, like another administrator's change: Home
  // Assistant sends both in one go, and the event is handled first.
  let events = 0;

  // Whether this page counts as listening.
  let listens = false;
  const listen = (now: boolean) => {
    if (now !== listens) {
      listens = now;
      listening += now ? 1 : -1;
    }
  };

  /** Let go of the subscription there is, if any. */
  const drop = () => {
    listen(false);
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

      listen(true);
      events++;
      settings.value = event.settings;
      Object.assign(known, event.settings);
      problem.value = undefined;
    }).catch((error: unknown) => {
      if (current === generation) {
        unsubscribe = undefined;
        listen(false);
        problem.value = problemOf(error);
        if (problem.value !== "failed") {
          retryLater();
        }
      }
      return undefined;
    });
  };

  // The connection is back, after Home Assistant restarted or the network
  // dropped. The connection subscribes again by itself, but a Spook that is
  // not ready yet refuses, and that refusal reaches nobody. So the page
  // starts over, and the first event brings every setting again.
  const reconnected = () => {
    clearTimeout(retryTimer);
    retryTimer = undefined;
    drop();
    subscribe();
  };

  const connection = hass.value.connection;
  connection.addEventListener("ready", reconnected);

  onScopeDispose(() => {
    stopped = true;
    clearTimeout(retryTimer);
    connection.removeEventListener("ready", reconnected);
    drop();
  });

  subscribe();

  /**
   * Changes these settings. The page shows the answer. Throws when Home
   * Assistant refuses, and the settings stay as they were.
   */
  const update = async (changes: Partial<SpookSettings>): Promise<void> => {
    busy.value = true;
    const asked = events;
    try {
      const answer = await updateSpookSettings(hass.value, changes);
      // What an event said since the change was asked for wins.
      if (events === asked) {
        settings.value = answer.settings;
      }
      if (listening === 0) {
        Object.assign(known, answer.settings);
      }
    } finally {
      busy.value = false;
    }
  };

  /**
   * What Spook holds, and how many events told it so far: read at the very
   * moment, not at the next render, which a save that just finished cannot
   * wait for. An answer and a newer event arrive together.
   */
  const heard = (): {
    settings: SpookSettings | undefined;
    events: number;
  } => ({
    settings: settings.value,
    events,
  });

  return { settings, problem, busy, update, heard };
};

// The Settings page shares one subscription across its sections.
export const SETTINGS: InjectionKey<ReturnType<typeof useSpookSettings>> =
  Symbol("settings");
export const usePageSettings = () => inject(SETTINGS, useSpookSettings, true);
