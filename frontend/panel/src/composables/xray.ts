/**
 * The whole home in X-ray, followed live while a page shows it.
 *
 * `spook/xray/subscribe` only ticks: something changed. The page then asks
 * `spook/xray/overview` for all of it again. Asking for all of it is cheap
 * (under a millisecond on a home of 400 devices), and the newest answer is
 * all there is to keep. The first ask goes once the subscription is there,
 * so no change falls between the two.
 */
import {
  fetchXrayOverview,
  type XrayOverview,
} from "@spook/shared/websocket/xray-overview";
import {
  isXrayNotLoaded,
  subscribeXray,
} from "@spook/shared/websocket/xray-subscribe";
import { onScopeDispose, ref, shallowRef } from "vue";
import { useHass } from "../hass";
import { problemOf, RETRY_AFTER, type RulesProblem } from "./rules";

export const useXrayOverview = () => {
  const hass = useHass();
  /** The newest answer, undefined until the first one came. */
  const overview = shallowRef<XrayOverview>();
  const problem = ref<RulesProblem>();

  let stopped = false;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let unsubscribe: Promise<(() => Promise<void>) | undefined> | undefined;
  // Counts up for every subscription, so a tick or an answer of an old one
  // that arrives late is recognised and ignored.
  let generation = 0;
  // An ask is under way, and whether a tick came in the meantime: then one
  // more ask follows, not one per tick.
  let asking = false;
  let askAgain = false;

  /** Let go of the subscription there is, if any. */
  const drop = () => {
    generation++;
    asking = false;
    askAgain = false;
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

  /** Spook is not there: wait for it, and start over once it is back. */
  const waitForSpook = (why: RulesProblem) => {
    drop();
    // What it showed is no longer followed, so it is not shown as if it were.
    overview.value = undefined;
    problem.value = why;
    if (why !== "failed") {
      retryLater();
    }
  };

  const ask = async (current: number) => {
    if (asking) {
      askAgain = true;
      return;
    }

    asking = true;
    try {
      do {
        askAgain = false;
        const answer = await fetchXrayOverview(hass.value);
        if (current !== generation) {
          return;
        }
        overview.value = answer;
        problem.value = undefined;
      } while (askAgain);
    } catch (error) {
      if (current === generation) {
        waitForSpook(problemOf(error));
      }
    } finally {
      if (current === generation) {
        asking = false;
      }
    }
  };

  const subscribe = () => {
    if (stopped) {
      return;
    }

    const current = ++generation;
    unsubscribe = subscribeXray(hass.value, (event) => {
      if (current !== generation) {
        return;
      }

      // Spook went, and the subscription with it.
      if (isXrayNotLoaded(event)) {
        waitForSpook("not_loaded");
        return;
      }

      void ask(current);
    })
      .then((stop) => {
        if (current === generation) {
          void ask(current);
        }
        return stop;
      })
      .catch((error: unknown) => {
        if (current === generation) {
          unsubscribe = undefined;
          waitForSpook(problemOf(error));
        }
        return undefined;
      });
  };

  // The connection is back, after Home Assistant restarted or the network
  // dropped. The subscription went with the old connection, so it starts
  // over, and asks for the whole home again.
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

  return { overview, problem };
};
