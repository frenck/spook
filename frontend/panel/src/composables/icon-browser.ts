/**
 * What the Icons tab shows: the lists of every set, and what
 * `spook/icons/` holds. Asked when the tab opens, never before: the list
 * of Material Design Icons alone is over 7,000 names.
 *
 * A set that cannot list leaves out only itself, like in the icon picker.
 * The folder can fail on its own: then the other sets still show, and the
 * page says it could not look at yours.
 */
import {
  inspectLocalIcons,
  type LocalIconsInspected,
} from "@spook/shared/websocket/local-icons-inspect";
import { onScopeDispose, ref, shallowRef } from "vue";
import { useHass } from "../hass";
import { loadIconOptions, type IconOption } from "../home-assistant-icons";
import { LOCAL_PREFIX } from "../icon-browser";
import { RETRY_AFTER } from "./rules";
import { sessionsProblemOf, type SessionsProblem } from "./sessions";

export type LocalIconsProblem = SessionsProblem;

export const useIconBrowser = () => {
  const hass = useHass();
  const options = shallowRef<IconOption[]>([]);
  const local = shallowRef<LocalIconsInspected>();
  const loaded = ref(false);
  const problem = ref<LocalIconsProblem>();

  let stopped = false;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;

  const readLocal = async () => {
    clearTimeout(retryTimer);
    retryTimer = undefined;
    try {
      const answer = await inspectLocalIcons(hass.value);
      if (stopped) {
        return;
      }
      local.value = answer;
      problem.value = undefined;
    } catch (error) {
      if (stopped) {
        return;
      }
      problem.value = sessionsProblemOf(error);
      // Spook reloads, or Home Assistant starts: ask again in a moment.
      if (problem.value === "not_loaded") {
        retryTimer = setTimeout(() => void readLocal(), RETRY_AFTER);
      }
    }
  };

  const read = async () => {
    const [found] = await Promise.all([
      // `my:` comes from the folder, also when the dashboard bundle lists
      // it too: the folder knows them where nothing draws them.
      loadIconOptions({ without: [LOCAL_PREFIX] }),
      readLocal(),
    ]);
    if (stopped) {
      return;
    }
    options.value = found;
    loaded.value = true;
  };

  void read();

  onScopeDispose(() => {
    stopped = true;
    clearTimeout(retryTimer);
  });

  // After a change to a file: the folder again, the other sets stay.
  return { options, local, loaded, problem, readLocal };
};
