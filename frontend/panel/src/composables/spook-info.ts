/** Which Spook is running, from `spook/info`. */
import { fetchSpookInfo, type SpookInfo } from "@spook/shared/websocket/info";
import { shallowRef } from "vue";
import { useHass } from "../hass";

export const useSpookInfo = () => {
  const hass = useHass();
  const info = shallowRef<SpookInfo>();

  fetchSpookInfo(hass.value).then(
    (answer) => {
      info.value = answer;
    },
    () => {
      // Not loaded, like while Spook reloads. The version is left out
      // rather than guessed.
    },
  );

  return info;
};
