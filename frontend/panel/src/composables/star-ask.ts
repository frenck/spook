/**
 * The ask for a star on the Overview: whether it shows, and its answer.
 *
 * Asked once, when the page shows. The ask does not come and go while
 * somebody looks at the page: it is there when they open it, or it is not.
 */
import { fetchHappinessMoves } from "@spook/shared/websocket/happiness-list-moves";
import { answerSpookStarAsk } from "@spook/shared/websocket/star-ask-answer";
import { fetchSpookStarAsk } from "@spook/shared/websocket/star-ask-get";
import { ref } from "vue";
import { useHass } from "../hass";
import { mayAskForStar, shouldAskForStar } from "../star-ask";

export const useStarAsk = () => {
  const hass = useHass();
  const asking = ref(false);

  const decide = async () => {
    const ask = await fetchSpookStarAsk(hass.value);

    // Not worth asking for the moves when the answer is no without them.
    if (!mayAskForStar(ask, new Date())) {
      return;
    }

    const { moves } = await fetchHappinessMoves(hass.value).catch(() => ({
      moves: [],
    }));
    asking.value = shouldAskForStar(ask, moves, new Date());
  };

  decide().catch(() => {
    // Not loaded, like while Spook reloads. No ask this time; the next
    // visit decides again.
  });

  /**
   * Gone for good: a star or a no thanks. Gone from the page right away,
   * whether or not Spook heard it. Not heard, the ask is back on a next
   * visit, which is better than a no thanks that does not go away.
   */
  const answer = () => {
    asking.value = false;
    answerSpookStarAsk(hass.value).catch(() => {
      // See above.
    });
  };

  return { asking, answer };
};
