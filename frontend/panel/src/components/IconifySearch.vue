<script setup lang="ts">
/**
 * Take an icon from Iconify: search some 200 open icon sets, pick one, and
 * Spook saves it as one of your `my:` icons. Local from then on.
 *
 * Nothing goes to Iconify until somebody searches, and then only what they
 * typed. Spook asks, not the browser, and hands out path data it cleaned.
 * Without Iconify, this card says so, and the rest of the tab works.
 *
 * Colour and emoji sets are not offered: Home Assistant draws an icon in
 * one colour. An icon the cleaner refuses shows greyed out, with why.
 */
import {
  fetchIconifySets,
  type IconifySet,
} from "@spook/shared/websocket/iconify-sets";
import {
  searchIconify,
  type IconifyResult,
} from "@spook/shared/websocket/iconify-search";
import { computed, ref, shallowRef, watch } from "vue";
import { useStrings } from "../composables/strings";
import { useHass } from "../hass";
import type { ExistingIcons } from "../icon-uploads";
import {
  errorCode,
  licencesOf,
  refusalKey,
  setsToSearch,
  splitIcon,
} from "../iconify";
import IconifyPick from "./IconifyPick.vue";
import PanelCard from "./PanelCard.vue";

defineProps<{
  existing: ExistingIcons;
}>();
const emit = defineEmits<{
  /** An icon was saved: the folder changed. */
  saved: [icon: string];
}>();

const hass = useHass();
const t = useStrings();

// Every set, or any licence: a value no prefix or licence has.
const ALL = "*";

const typed = ref("");
// What was searched for: the results are of this, not of what is typed now.
const query = ref("");
const sets = shallowRef<IconifySet[]>();
const set = ref(ALL);
const license = ref(ALL);
const results = shallowRef<IconifyResult[]>([]);
const page = ref(0);
const more = ref(false);
const searching = ref(false);
const searched = ref(false);
const problem = ref<string>();
const picked = ref<string>();

const setItems = computed(() => [
  { label: t("icons_page.iconify.all_sets"), value: ALL },
  ...(sets.value ?? []).map((found) => ({
    label: `${found.name} (${found.license})`,
    value: found.prefix,
  })),
]);
const licenseItems = computed(() => [
  { label: t("icons_page.iconify.any_license"), value: ALL },
  ...licencesOf(sets.value ?? []).map((found) => ({
    label: found,
    value: found,
  })),
]);

let asked = 0;
const ask = async (wanted: number) => {
  const words = query.value;
  if (!words) {
    return;
  }

  const ask = ++asked;
  searching.value = true;
  problem.value = undefined;
  try {
    // The sets come with the first search, never before: nothing goes to
    // Iconify until somebody asks.
    sets.value ??= (await fetchIconifySets(hass.value)).sets;
    const found = await searchIconify(hass.value, words, {
      page: wanted,
      sets: setsToSearch(sets.value, {
        set: set.value === ALL ? undefined : set.value,
        license: license.value === ALL ? undefined : license.value,
      }),
    });
    if (ask !== asked) {
      return;
    }
    results.value =
      wanted === 0 ? found.icons : [...results.value, ...found.icons];
    page.value = wanted;
    more.value = found.more;
    searched.value = true;
  } catch (error) {
    if (ask === asked) {
      problem.value = t(refusalKey(errorCode(error)));
      // The results of the search before are not of these words.
      if (wanted === 0) {
        results.value = [];
        more.value = false;
      }
    }
  } finally {
    if (ask === asked) {
      searching.value = false;
    }
  }
};

const search = () => {
  query.value = typed.value.trim();
  picked.value = undefined;
  void ask(0);
};
watch([set, license], () => {
  if (query.value) {
    void ask(0);
  }
});
// A set picked narrows more than a licence: the licence filter goes.
watch(set, (value) => {
  if (value !== ALL) {
    license.value = ALL;
  }
});

const pickedResult = computed(() =>
  results.value.find((result) => result.icon === picked.value),
);

const pick = (icon: string) => {
  picked.value = picked.value === icon ? undefined : icon;
};

const refusalOf = (result: IconifyResult) =>
  result.refused
    ? t(refusalKey(result.refused.code), result.refused.placeholders)
    : undefined;

const onSaved = (icon: string) => {
  picked.value = undefined;
  emit("saved", icon);
};
</script>

<template>
  <PanelCard
    :title="t('icons_page.iconify.title')"
    icon="i-mdi-cloud-search-outline"
    data-iconify
  >
    <div class="flex flex-col gap-3 px-4 py-3.5 sm:px-5">
      <p class="text-sm text-muted">{{ t("icons_page.iconify.intro") }}</p>

      <form
        class="flex flex-col gap-2 sm:flex-row"
        role="search"
        @submit.prevent="search"
      >
        <label for="iconify-search" class="sr-only">
          {{ t("icons_page.iconify.search") }}
        </label>
        <UInput
          id="iconify-search"
          v-model="typed"
          type="search"
          icon="i-mdi-magnify"
          :placeholder="t('icons_page.iconify.search_placeholder')"
          autocomplete="off"
          spellcheck="false"
          maxlength="100"
          class="w-full"
          data-iconify-query
        />
        <UButton
          type="submit"
          :loading="searching"
          loading-icon="i-mdi-loading"
          :disabled="!typed.trim()"
          class="justify-center"
          data-iconify-search
        >
          {{ t("icons_page.iconify.search_button") }}
        </UButton>
      </form>

      <p class="text-xs text-dimmed" data-iconify-privacy>
        {{ t("icons_page.iconify.privacy") }}
      </p>

      <div v-if="sets" class="grid gap-2 sm:grid-cols-2" data-iconify-filters>
        <label class="flex flex-col gap-1 text-sm">
          <span class="font-medium text-highlighted">
            {{ t("icons_page.iconify.set") }}
          </span>
          <USelect
            v-model="set"
            :items="setItems"
            class="w-full"
            data-iconify-set
          />
        </label>
        <label class="flex flex-col gap-1 text-sm">
          <span class="font-medium text-highlighted">
            {{ t("icons_page.iconify.license_filter") }}
          </span>
          <USelect
            v-model="license"
            :items="licenseItems"
            :disabled="set !== ALL"
            class="w-full"
            data-iconify-license-filter
          />
        </label>
      </div>

      <UAlert
        v-if="problem"
        color="warning"
        variant="subtle"
        icon="i-mdi-cloud-off-outline"
        :title="problem"
        data-iconify-problem
      />

      <p
        v-else-if="searched && results.length === 0"
        class="text-[13px] text-muted"
        aria-live="polite"
        data-iconify-nothing
      >
        {{ t("icons_page.iconify.no_match") }}
      </p>
    </div>

    <div v-if="results.length" class="border-t border-muted px-2 py-2 sm:px-3">
      <ul
        class="grid grid-cols-[repeat(auto-fill,minmax(6.5rem,1fr))] gap-1"
        :aria-label="t('icons_page.iconify.results')"
        data-iconify-results
      >
        <li v-for="result in results" :key="result.icon">
          <button
            type="button"
            class="flex h-full w-full flex-col items-center gap-1.5 rounded-md px-1.5 pt-2.5 pb-1.5 text-default transition-colors hover:bg-elevated focus-visible:bg-elevated focus-visible:outline-2 focus-visible:outline-primary"
            :class="{
              'bg-elevated ring-1 ring-primary': picked === result.icon,
              'opacity-45': result.refused,
            }"
            :aria-pressed="picked === result.icon"
            :aria-label="result.icon"
            :title="refusalOf(result)"
            :data-iconify-result="result.icon"
            :data-refused="result.refused ? result.refused.code : undefined"
            @click="pick(result.icon)"
          >
            <svg
              v-if="result.path"
              viewBox="0 0 24 24"
              class="size-8 fill-current"
              aria-hidden="true"
              focusable="false"
            >
              <path
                v-if="result.secondaryPath"
                :d="result.secondaryPath"
                opacity="0.5"
              />
              <path :d="result.path" />
            </svg>
            <UIcon
              v-else
              name="i-mdi-cancel"
              class="size-8 text-dimmed"
              aria-hidden="true"
            />
            <span
              class="line-clamp-2 w-full text-center text-xs/4 break-words"
              aria-hidden="true"
            >
              <span class="text-dimmed"
                >{{ splitIcon(result.icon).prefix }}:</span
              >{{ splitIcon(result.icon).name }}
            </span>
            <span class="text-[11px]/3 text-muted">
              {{
                result.refused ? t("icons_page.iconify.cannot") : result.license
              }}
            </span>
          </button>
        </li>
      </ul>

      <div v-if="more" class="flex justify-center pt-2 pb-1">
        <UButton
          color="neutral"
          variant="outline"
          :loading="searching"
          loading-icon="i-mdi-loading"
          data-iconify-more
          @click="ask(page + 1)"
        >
          {{ t("icons_page.iconify.more") }}
        </UButton>
      </div>
    </div>

    <div
      v-if="picked"
      class="border-t border-muted px-4 py-4 sm:px-5"
      data-iconify-picked
    >
      <UAlert
        v-if="pickedResult?.refused"
        color="warning"
        variant="subtle"
        icon="i-mdi-file-cancel-outline"
        :title="t('icons_page.upload.refused')"
        :description="refusalOf(pickedResult)"
        data-refused
      />
      <IconifyPick
        v-else
        :key="picked"
        :icon="picked"
        :query="query"
        :existing="existing"
        @saved="onSaved"
        @close="picked = undefined"
      />
    </div>
  </PanelCard>
</template>
