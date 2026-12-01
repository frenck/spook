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
import { ref, shallowRef, watch, type Ref } from "vue";
import { useHass } from "../hass";
import { problemOf, type RulesProblem } from "./rules";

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

  const ask = async () => {
    const current = ++asked;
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
      }
    }
  };

  // Also when the happiness turns null, like when Spook goes: the answer
  // says so, and the one after its return brings the moves back.
  watch([happiness, happinessProblem], () => void ask(), { immediate: true });

  return { moves, loaded, problem };
};
