/**
 * What Spook keeps for the signed in user alone, while a page shows it. See
 * `@spook/shared/user-data`: it lives in Home Assistant's store of each
 * user, and follows changes from another browser of the same user.
 */
import {
  saveSpookUserData,
  subscribeSpookUserData,
  type SpookUserData,
} from "@spook/shared/user-data";
import { onScopeDispose, ref, shallowRef } from "vue";
import { useHass } from "../hass";

export const useSpookUserData = () => {
  const hass = useHass();

  // Undefined until Home Assistant answered.
  const data = shallowRef<SpookUserData>();
  const failed = ref(false);

  let stop: (() => Promise<void>) | undefined;
  let gone = false;

  subscribeSpookUserData(hass.value, (kept) => {
    data.value = kept;
  }).then(
    (unsubscribe) => {
      if (gone) {
        void unsubscribe().catch(() => {});
        return;
      }
      stop = unsubscribe;
    },
    () => {
      failed.value = true;
    },
  );

  onScopeDispose(() => {
    gone = true;
    void stop?.().catch(() => {});
  });

  /**
   * Keeps a change, next to what is kept already. Resolves once Home
   * Assistant has it; the subscription brings the new state.
   */
  const save = (changes: SpookUserData): Promise<void> =>
    saveSpookUserData(hass.value, { ...data.value, ...changes });

  return { data, failed, save };
};
