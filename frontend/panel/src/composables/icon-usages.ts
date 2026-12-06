/**
 * Where the icons of the home are used, for the Icons tab. Asked once when
 * the tab opens, and again after one of your icons changed: Spook keeps the
 * answer, so asking again is cheap, and never per keystroke.
 *
 * While Spook starts, asked again in a moment. Anything else, the tab still
 * works, and says it could not find out.
 */
import {
  getIconUsages,
  type IconUsages,
} from "@spook/shared/websocket/icons-usages";
import { onScopeDispose, ref, shallowRef } from "vue";
import { useHass } from "../hass";
import { RETRY_AFTER } from "./rules";
import { sessionsProblemOf } from "./sessions";

export const useIconUsages = () => {
  const hass = useHass();
  const usages = shallowRef<IconUsages>();
  const failed = ref(false);

  let stopped = false;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;

  const readUsages = async () => {
    clearTimeout(retryTimer);
    retryTimer = undefined;
    try {
      const answer = await getIconUsages(hass.value);
      if (stopped) {
        return;
      }
      usages.value = answer;
      failed.value = false;
    } catch (error) {
      if (stopped) {
        return;
      }
      if (sessionsProblemOf(error) === "not_loaded") {
        retryTimer = setTimeout(() => void readUsages(), RETRY_AFTER);
        return;
      }
      failed.value = true;
    }
  };

  void readUsages();

  onScopeDispose(() => {
    stopped = true;
    clearTimeout(retryTimer);
  });

  return { usages, failed, readUsages };
};
