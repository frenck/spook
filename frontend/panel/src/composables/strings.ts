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
 * A string of one of Spook's entities, by its key under `entity`, like
 * `sensor.happiness_mood.name`.
 */
export const useEntityStrings = (): Translate => {
  const hass = useHass();
  return (key, values) =>
    hass.value.localize(`component.spook.entity.${key}`, values);
};

/**
 * A string of one of Spook's preview features in Labs, by its key under
 * `preview_features`, like `panel.name`. Labs shows the same words.
 */
export const usePreviewFeatureStrings = (): Translate => {
  const hass = useHass();
  return (key, values) =>
    hass.value.localize(`component.spook.preview_features.${key}`, values);
};

/**
 * Loads the panel's strings, the titles of Spook's issues, the names of its
 * entities and of its preview features, and again whenever the language
 * changes. True once they are in.
 *
 * The names of the lenses and the moods are those of the happiness sensors:
 * one set of words for the panel, a dashboard and the entities.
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
        hass.value.loadBackendTranslation("entity", "spook"),
        hass.value.loadBackendTranslation("preview_features", "spook"),
      ]);
      loaded.value = true;
    },
    { immediate: true },
  );

  return loaded;
};
