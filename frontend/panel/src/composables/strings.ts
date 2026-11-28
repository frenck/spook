/** Spook's strings, for the pages of the panel. */
import type { LocalizeValues } from "@spook/shared/hass";
import { localize, loadTranslations } from "@spook/shared/localize";
import { loadIssueTranslations } from "@spook/shared/repairs";
import { ref, watch, type Ref } from "vue";
import { useHass } from "../hass";

export type Translate = (key: string, values?: LocalizeValues) => string;

/** A string of the panel by its key under `config_panel`, like `repairs.title`. */
export const useStrings = (): Translate => {
  const hass = useHass();
  return (key, values) => localize(hass.value, key, values);
};

/**
 * Loads the panel's strings and the titles of Spook's issues, and again
 * whenever the language changes. True once they are in.
 */
export const useTranslationsLoaded = (): Ref<boolean> => {
  const hass = useHass();
  const loaded = ref(false);

  watch(
    () => hass.value.language,
    async () => {
      await Promise.all([
        loadTranslations(hass.value),
        loadIssueTranslations(hass.value),
      ]);
      loaded.value = true;
    },
    { immediate: true },
  );

  return loaded;
};
