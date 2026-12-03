/**
 * Every user's sessions and long-lived access tokens, and the button that
 * removes one.
 *
 * `spook/sessions/list` is a list, not a subscription: Home Assistant fires
 * no event when somebody signs in. So it is asked when the page opens, when
 * the connection is back, and when the tab is looked at again. A remove
 * answers with the list, so it shows at once.
 */
import { isNotLoaded } from "@spook/shared/websocket/command";
import {
  fetchSpookSessions,
  type SpookSessions,
} from "@spook/shared/websocket/sessions-list";
import { removeSpookSession } from "@spook/shared/websocket/sessions-remove";
import { onScopeDispose, ref, shallowRef } from "vue";
import { useHass } from "../hass";
import { RETRY_AFTER } from "./rules";

export type SessionsProblem = "not_loaded" | "failed";

const codeOf = (error: unknown): unknown =>
  typeof error === "object" && error !== null
    ? (error as { code?: unknown }).code
    : undefined;

/**
 * Why the list could not be asked. `unknown_command` is what Home Assistant
 * answers while Spook has not registered its commands yet: on its way.
 */
export const sessionsProblemOf = (error: unknown): SessionsProblem =>
  isNotLoaded(error) || codeOf(error) === "unknown_command"
    ? "not_loaded"
    : "failed";

/** The refusals of a remove the page has its own words for. */
const REFUSALS = ["not_found", "not_allowed", "current_session"] as const;

export type SessionRefusal = (typeof REFUSALS)[number];

/**
 * Why a remove was refused, when the page knows the reason. Home Assistant
 * sends its reason in English only, so the page says it in its own words.
 * Undefined for anything else, which keeps Home Assistant's message.
 */
export const sessionRefusalOf = (error: unknown): SessionRefusal | undefined =>
  REFUSALS.find((refusal) => refusal === codeOf(error));

export const useSpookSessions = () => {
  const hass = useHass();
  const sessions = shallowRef<SpookSessions>();
  const loaded = ref(false);
  const problem = ref<SessionsProblem>();
  // The tokens with a remove under way.
  const busy = shallowRef<ReadonlySet<string>>(new Set());

  let stopped = false;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  // Counts up for every ask, so an answer that arrives after a newer one
  // is recognised and dropped.
  let generation = 0;

  const read = async () => {
    const current = ++generation;
    clearTimeout(retryTimer);
    retryTimer = undefined;

    let answer: SpookSessions;
    try {
      answer = await fetchSpookSessions(hass.value);
    } catch (error) {
      if (current !== generation || stopped) {
        return;
      }
      problem.value = sessionsProblemOf(error);
      loaded.value = true;
      if (problem.value === "not_loaded") {
        retryTimer = setTimeout(() => void read(), RETRY_AFTER);
      }
      return;
    }

    if (current !== generation || stopped) {
      return;
    }
    sessions.value = answer;
    problem.value = undefined;
    loaded.value = true;
  };

  /**
   * Removes one, and shows what Home Assistant answers. A read under way
   * is dropped: this answer is newer. A read asked after it is not, and may
   * have seen somebody sign in since, so then the list is asked once more.
   * A refusal is thrown on, and the list asked again: it may be gone
   * already, removed in another tab.
   */
  const remove = async (tokenId: string) => {
    busy.value = new Set([...busy.value, tokenId]);
    const current = ++generation;
    try {
      const answer = await removeSpookSession(hass.value, tokenId);
      if (stopped) {
        return;
      }
      if (current !== generation) {
        void read();
        return;
      }
      clearTimeout(retryTimer);
      retryTimer = undefined;
      sessions.value = answer;
      // This answer is the whole list, so a read that failed meanwhile no
      // longer stands between it and the page.
      problem.value = undefined;
      loaded.value = true;
    } catch (error) {
      void read();
      throw error;
    } finally {
      const next = new Set(busy.value);
      next.delete(tokenId);
      busy.value = next;
    }
  };

  // The connection is back, after Home Assistant restarted or the network
  // dropped. Who signed in meanwhile, nothing told.
  const connection = hass.value.connection;
  const reconnected = () => void read();
  connection.addEventListener("ready", reconnected);

  // Back on this tab. Somebody may have signed in, or out, since.
  const lookedAt = () => {
    if (document.visibilityState === "visible") {
      void read();
    }
  };
  document.addEventListener("visibilitychange", lookedAt);

  onScopeDispose(() => {
    stopped = true;
    clearTimeout(retryTimer);
    connection.removeEventListener("ready", reconnected);
    document.removeEventListener("visibilitychange", lookedAt);
  });

  void read();

  return { loaded, problem, sessions, busy, remove };
};
