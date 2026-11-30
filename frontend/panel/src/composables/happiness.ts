/**
 * Spook's happiness, followed live while a page shows it.
 *
 * `spook/happiness/subscribe` sends the whole happiness in every event, so
 * the newest one is all there is to keep. Right after a start it is null
 * until the home settled.
 */
import {
  isHappinessNotLoaded,
  subscribeSpookHappiness,
  type SpookHappiness,
} from "@spook/shared/websocket/happiness-subscribe";
import { onScopeDispose, ref, shallowRef } from "vue";
import { useHass } from "../hass";
import { problemOf, RETRY_AFTER, type RulesProblem } from "./rules";

export const useSpookHappiness = () => {
  const hass = useHass();
  /** Null while Spook has no word yet, like right after a start. */
  const happiness = shallowRef<SpookHappiness | null>(null);
  /** True once the first event came. */
  const loaded = ref(false);
  const problem = ref<RulesProblem>();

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

    unsubscribe = subscribeSpookHappiness(hass.value, (event) => {
      if (current !== generation) {
        return;
      }

      if (isHappinessNotLoaded(event)) {
        // Spook went, and the subscription with it. The number it sent
        // last is no longer followed, so it is not shown as if it were.
        drop();
        happiness.value = null;
        problem.value = "not_loaded";
        retryLater();
        return;
      }

      happiness.value = event.happiness;
      problem.value = undefined;
      loaded.value = true;
    }).catch((error: unknown) => {
      if (current === generation) {
        unsubscribe = undefined;
        // Like after a reconnect while Home Assistant starts: the number
        // from before is no longer followed, so it is not shown as if it were.
        happiness.value = null;
        problem.value = problemOf(error);
        if (problem.value !== "failed") {
          retryLater();
        }
      }
      return undefined;
    });
  };

  // The connection is back, after Home Assistant restarted or the network
  // dropped. The subscription went with the old connection, so it starts
  // over, and its first event is the whole happiness again.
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

  return { loaded, happiness, problem };
};
