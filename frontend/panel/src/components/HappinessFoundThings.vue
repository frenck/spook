<script setup lang="ts">
/**
 * The things behind a check of Spook's happiness, by name: the devices that
 * went offline, the integrations that keep retrying.
 *
 * A device leads to its page in X-ray, which knows every device there is
 * and leads on to the one in Home Assistant. An integration leads straight
 * to its own page in Home Assistant, with the reason it gave.
 */
import {
  entryReason,
  integrationName,
  integrationPath,
  loadEntryTranslations,
} from "@spook/shared/config-entry";
import type { HappinessFound } from "@spook/shared/websocket/happiness-list-found";
import { computed, ref, watch } from "vue";
import { useNow } from "../composables/now";
import { useStrings } from "../composables/strings";
import { FOUND_SHOWN, lastedFor } from "../happiness";
import { followInHomeAssistant, useHass } from "../hass";
import { focusPath } from "../xray-focus";

const props = defineProps<{ found: readonly HappinessFound[] }>();

const hass = useHass();
const t = useStrings();
const now = useNow();

const showsAll = ref(false);

// One more than fits is shown right away: "and 1 more" takes the same room.
const folds = computed(() => props.found.length > FOUND_SHOWN + 1);
const shown = computed(() =>
  folds.value && !showsAll.value
    ? props.found.slice(0, FOUND_SHOWN)
    : props.found,
);

// The names of the integrations, and their reasons in the language of the
// person. Until they are in, and when they cannot be read, an integration
// goes by its domain and its reason by what it said.
const reasons = computed(() =>
  props.found.flatMap(({ integration }) => integration ?? []),
);
const translationsNeeded = computed(() =>
  [
    hass.value.language,
    ...reasons.value.map(
      (reason) =>
        `${reason.domain} ${reason.error_reason_translation_domain} ${reason.error_reason_translation_key}`,
    ),
  ].join(),
);
const translationsRead = ref(0);
watch(
  translationsNeeded,
  async () => {
    if (!reasons.value.length) {
      return;
    }
    try {
      await loadEntryTranslations(hass.value, reasons.value);
      translationsRead.value++;
    } catch {
      // The domain and the untranslated reason say enough.
    }
  },
  { immediate: true },
);

const rows = computed(() => {
  void translationsRead.value;
  return shown.value.map((thing) => {
    const { integration } = thing;
    if (integration) {
      const name = integrationName(hass.value, integration.domain);
      return {
        id: thing.thing_id,
        name,
        page: integrationPath(integration),
        // The title only where it says more, like which of two bridges.
        details: [
          thing.name === name ? "" : thing.name,
          entryReason(hass.value, integration),
        ].filter(Boolean),
      };
    }

    // First seen is when Spook looked, so it lasts at least that long.
    const duration =
      thing.first_seen &&
      lastedFor(thing.first_seen, hass.value.language, now.value);
    return {
      id: thing.thing_id,
      name: thing.name,
      xray: `${focusPath(thing.thing_id)}?lens=problems`,
      details: [
        thing.area ?? "",
        duration ? t("happiness.found.at_least", { duration }) : "",
      ].filter(Boolean),
    };
  });
});

const LINK = "font-medium text-primary hover:underline";
</script>

<template>
  <div class="mt-1.5 text-[13px]/relaxed" data-found-things>
    <ul class="flex flex-col gap-1">
      <li
        v-for="row in rows"
        :key="row.id"
        class="wrap-anywhere text-muted"
        :data-found-thing="row.id"
      >
        <RouterLink v-if="row.xray" :to="row.xray" :class="LINK">
          {{ row.name }}
        </RouterLink>
        <a
          v-else
          :href="row.page"
          :class="LINK"
          @click="followInHomeAssistant($event, row.page!)"
        >
          {{ row.name }}
        </a>
        <template v-for="(detail, index) in row.details" :key="index">
          · {{ detail }}
        </template>
      </li>
    </ul>
    <button
      v-if="folds"
      type="button"
      class="mt-1 flex items-center gap-1 text-muted transition-colors hover:text-highlighted"
      :aria-expanded="showsAll"
      data-found-more
      @click="showsAll = !showsAll"
    >
      {{
        showsAll
          ? t("happiness.cheer.show_fewer")
          : t("xray.list.more", { count: found.length - FOUND_SHOWN })
      }}
      <UIcon
        name="i-mdi-chevron-down"
        class="size-4 transition-transform"
        :class="{ 'rotate-180': showsAll }"
      />
    </button>
  </div>
</template>
