/**
 * Something of X-ray, followed live while a page shows it.
 *
 * `spook/xray/subscribe` only ticks: something changed, and in which areas.
 * The page then asks for what it shows again, when the tick matters to it.
 * Asking again is cheap, and the newest answer is all there is to keep. The
 * first ask goes once the subscription is there, so no change falls between
 * the two.
 *
 * A read that failed for good lets the subscription go: no tick asks again
 * after it, only a reconnect does. `retry` starts over on request, for the
 * home that is quiet.
 */
import type { HomeAssistant } from "@spook/shared/hass";
import {
  isXrayNotLoaded,
  subscribeXray,
  type XrayTick,
} from "@spook/shared/websocket/xray-subscribe";
import { onScopeDispose, ref, shallowRef } from "vue";
import { useHass } from "../hass";
import { problemOf, RETRY_AFTER, type RulesProblem } from "./rules";

/** Whether a tick changes what the page shows, given what it shows now. */
export type XrayMatters<Answer> = (
  tick: XrayTick,
  answer: Answer | undefined,
) => boolean;

export const useXrayFollow = <Answer>(
  ask: (hass: HomeAssistant) => Promise<Answer>,
  matters: XrayMatters<Answer> = () => true,
) => {
  const hass = useHass();
  /** The newest answer, undefined until the first one came. */
  const answer = shallowRef<Answer>();
  const problem = ref<RulesProblem>();
  /** A retry is under way, until it answers or fails again. */
  const retrying = ref(false);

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
    answer.value = undefined;
    problem.value = why;
    retrying.value = false;
    if (why !== "failed") {
      retryLater();
    }
  };

  const askNow = async (current: number) => {
    if (asking) {
      askAgain = true;
      return;
    }

    asking = true;
    try {
      do {
        askAgain = false;
        const answered = await ask(hass.value);
        if (current !== generation) {
          return;
        }
        answer.value = answered;
        problem.value = undefined;
        retrying.value = false;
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

      if (matters(event, answer.value)) {
        void askNow(current);
      }
    })
      .then((stop) => {
        if (current === generation) {
          void askNow(current);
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
  // over, and asks again.
  const reconnected = () => {
    clearTimeout(retryTimer);
    retryTimer = undefined;
    drop();
    subscribe();
  };

  /** Starts over after a read that failed, once at a time. */
  const retry = () => {
    if (retrying.value || problem.value !== "failed") {
      return;
    }

    retrying.value = true;
    drop();
    subscribe();
  };

  /**
   * Asks again now, for what changes without a tick, like statistics that
   * compile every five minutes. Not while Spook is away or a read failed:
   * then it waits, or a retry starts over.
   */
  const refresh = () => {
    if (!stopped && unsubscribe !== undefined && problem.value === undefined) {
      void askNow(generation);
    }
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

  return { answer, problem, retrying, retry, refresh };
};
