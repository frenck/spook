/**
 * What moved Spook's happiness, asked again whenever the happiness moves.
 *
 * `spook/happiness/list_moves` is not followed live. Spook notes a move
 * before it sends the new happiness, so asking again on every happiness
 * event finds it, without a second subscription.
 */
import {
  fetchHappinessMoves,
  type HappinessMove,
} from "@spook/shared/websocket/happiness-list-moves";
import type { SpookHappiness } from "@spook/shared/websocket/happiness-subscribe";
import { onScopeDispose, ref, shallowRef, watch, type Ref } from "vue";
import { useHass } from "../hass";
import { problemOf, RETRY_AFTER, type RulesProblem } from "./rules";

/**
 * `happiness` and `happinessProblem` are those of `useSpookHappiness`. Both
 * are followed: right after Spook is back the happiness can be null as it
 * was before, and only the problem going away says it is back.
 */
export const useHappinessMoves = (
  happiness: Ref<SpookHappiness | null>,
  happinessProblem: Ref<RulesProblem | undefined>,
) => {
  const hass = useHass();
  /** Every move that is kept, the oldest first. */
  const moves = shallowRef<HappinessMove[]>([]);
  /** True once the first answer came. */
  const loaded = ref(false);
  const problem = ref<RulesProblem>();

  // Counts up for every ask, so an answer that arrives after a newer ask
  // went out is recognised and ignored.
  let asked = 0;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;

  const ask = async () => {
    const current = ++asked;
    clearTimeout(retryTimer);
    retryTimer = undefined;
    try {
      const answer = await fetchHappinessMoves(hass.value);
      if (current === asked) {
        moves.value = answer.moves;
        problem.value = undefined;
        loaded.value = true;
      }
    } catch (error) {
      if (current === asked) {
        problem.value = problemOf(error);
        // Like while Spook sets up: asking again later works. A command
        // that failed outright fails again, so that one waits for a reload.
        if (problem.value !== "failed") {
          retryTimer = setTimeout(() => void ask(), RETRY_AFTER);
        }
      }
    }
  };

  // Also when the happiness turns null, like when Spook goes: the answer
  // says so, and the one after its return brings the moves back.
  watch([happiness, happinessProblem], () => void ask(), { immediate: true });

  // The connection is back, after Home Assistant restarted or the network
  // dropped. The happiness can come back as it was, null and all, so the
  // moves are asked for on their own.
  const reconnected = () => void ask();
  const connection = hass.value.connection;
  connection.addEventListener("ready", reconnected);

  onScopeDispose(() => {
    // An answer that comes after the page is gone changes nothing either.
    asked++;
    clearTimeout(retryTimer);
    connection.removeEventListener("ready", reconnected);
  });

  return { moves, loaded, problem };
};
