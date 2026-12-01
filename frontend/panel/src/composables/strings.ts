/** Spook's strings, for the pages of the panel. */
import type { LocalizeFunc, LocalizeValues } from "@spook/shared/hass";
import { localize, loadTranslations } from "@spook/shared/localize";
import { loadIssueTranslations } from "@spook/shared/repairs";
import {
  computed,
  onScopeDispose,
  ref,
  shallowRef,
  watch,
  type ComputedRef,
  type Ref,
} from "vue";
import { useHass } from "../hass";
import { RETRY_AFTER } from "./rules";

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
 * The strings of Spook's preview features in Labs, by their key under
 * `preview_features`, like `panel.name`. Labs shows the same words.
 *
 * Loaded here, for the page that uses them, not by the shell: they decide
 * whether a switch asks first, so `ready` says whether they are in for the
 * language of now. Until then, a missing sentence could pass for a switch
 * that asks nothing. A load that fails is tried again, and only this page
 * waits for it.
 */
export const usePreviewFeatureStrings = (): {
  t: Translate;
  ready: ComputedRef<boolean>;
} => {
  const hass = useHass();
  // The `localize` the load resolved with: it has the strings in, while the
  // `hass` of the page may still hold the one from before.
  const loaded = shallowRef<LocalizeFunc>();
  let retryTimer: ReturnType<typeof setTimeout> | undefined;

  const load = async (language: string) => {
    try {
      const localize = await hass.value.loadBackendTranslation(
        "preview_features",
        "spook",
      );
      if (hass.value.language === language) {
        loaded.value = localize;
      }
    } catch {
      if (hass.value.language === language) {
        retryTimer = setTimeout(() => void load(language), RETRY_AFTER);
      }
    }
  };

  watch(
    () => hass.value.language,
    (language) => {
      clearTimeout(retryTimer);
      loaded.value = undefined;
      void load(language);
    },
    { immediate: true },
  );
  onScopeDispose(() => clearTimeout(retryTimer));

  return {
    t: (key, values) =>
      (loaded.value ?? hass.value.localize)(
        `component.spook.preview_features.${key}`,
        values,
      ),
    ready: computed(() => loaded.value !== undefined),
  };
};

/**
 * Loads the panel's strings, the titles of Spook's issues, and the names of
 * its entities, and again whenever the language changes. True once they are
 * in.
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
      ]);
      loaded.value = true;
    },
    { immediate: true },
  );

  return loaded;
};
