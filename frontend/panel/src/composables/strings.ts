/** Spook's strings, for the pages of the panel. */
import type { LocalizeValues } from "@spook/shared/hass";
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
 * Asked here, for the page that uses them, not by the shell: they decide
 * whether a switch asks first, so `ready` says whether they are in for the
 * language of now. Until then, a missing sentence could pass for a switch
 * that asks nothing.
 *
 * Asked with `frontend/get_translations` itself, not through `hass`: Home
 * Assistant marks a category as loaded before it fetches it, so a second
 * ask, or one after a failure, would answer without the strings. This one
 * always fetches, and holds what it got. A failure is asked again later,
 * while the page is there.
 */
export const usePreviewFeatureStrings = (): {
  t: Translate;
  ready: ComputedRef<boolean>;
} => {
  const hass = useHass();
  const strings = shallowRef<Record<string, string>>();
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  // Counts every ask. Only the newest one acts on its answer, or plans the
  // next ask: one that a change of language overtook, even back to the
  // language it asked for, is left be.
  let asks = 0;

  const load = async (language: string) => {
    const ask = ++asks;
    try {
      const answer = await hass.value.callWS<{
        resources: Record<string, string>;
      }>({
        type: "frontend/get_translations",
        language,
        category: "preview_features",
        integration: ["spook"],
      });
      if (!stopped && ask === asks) {
        strings.value = answer.resources;
      }
    } catch {
      if (!stopped && ask === asks) {
        retryTimer = setTimeout(() => void load(language), RETRY_AFTER);
      }
    }
  };

  watch(
    () => hass.value.language,
    (language) => {
      clearTimeout(retryTimer);
      strings.value = undefined;
      void load(language);
    },
    { immediate: true },
  );
  onScopeDispose(() => {
    stopped = true;
    clearTimeout(retryTimer);
  });

  return {
    // Spook's preview feature strings have no placeholders.
    t: (key) =>
      strings.value?.[`component.spook.preview_features.${key}`] ?? "",
    ready: computed(() => strings.value !== undefined),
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
