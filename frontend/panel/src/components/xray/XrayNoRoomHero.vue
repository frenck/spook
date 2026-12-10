<script setup lang="ts">
/**
 * Around the whole home, in either view: when most of the home has no room
 * yet, the nudge carries the page. The way to the list of No room yet and
 * to the areas in Home Assistant, above the picture or the list.
 *
 * With the picture, what has no room comes in squares by integration, and
 * the house below them, as wide as without the nudge. The list is words, so
 * above it the nudge alone. Below the threshold, nothing changes: the view
 * alone.
 */
import type { XrayOverview } from "@spook/shared/websocket/xray-overview";
import { computed } from "vue";
import { useStrings } from "../../composables/strings";
import { navigateInHomeAssistant, useHass } from "../../hass";
import type { XrayView } from "../../composables/xray-view";
import type { Home } from "../../xray";
import {
  AREAS_PATH,
  groupByIntegration,
  mostHaveNoRoom,
} from "../../xray-no-room";
import SpookGhost from "../SpookGhost.vue";

const props = defineProps<{
  home: Home;
  /** The view it is around. */
  view: XrayView;
  /** What the home was read from: the integration of each device. */
  overview: XrayOverview | undefined;
}>();
const t = useStrings();
const hass = useHass();

/** How many integrations get a group of their own, before the rest. */
const NAMED_GROUPS = 5;
/** Squares a group draws at most. The number says how many there are. */
const SQUARES = 60;

const most = computed(() => mostHaveNoRoom(props.home));

const groups = computed(() => {
  if (!most.value || props.view === "list") {
    return [];
  }

  const integrations = new Map(
    (props.overview?.devices ?? []).map((device) => [
      device.id,
      device.integration_name,
    ]),
  );
  const things = props.home.noRoom.map((device) => ({
    ...device,
    integration: integrations.get(device.id) ?? null,
  }));
  return groupByIntegration(things, NAMED_GROUPS, hass.value.language);
});

const openAreas = (event: MouseEvent) => {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) {
    return;
  }
  if (navigateInHomeAssistant(AREAS_PATH)) {
    event.preventDefault();
  }
};
</script>

<template>
  <div v-if="!most" class="flex flex-col">
    <slot />
  </div>

  <div
    v-else
    :class="
      view === 'list'
        ? 'flex flex-col'
        : 'xray-canvas xray-backdrop flex flex-col gap-4 p-4 sm:p-5 lg:overflow-y-auto'
    "
    data-xray-hero
  >
    <!-- Above the list, as wide as the list. -->
    <div
      :class="
        view === 'list'
          ? 'mx-auto w-full max-w-300 px-3 pt-4 sm:px-8 sm:pt-6'
          : 'contents'
      "
    >
      <section
        class="xray-hero flex flex-col gap-5 rounded-2xl border border-(--xray-border) p-5 sm:flex-row sm:items-center sm:gap-6 sm:p-6"
        :class="{ 'max-w-230': view === 'list' }"
      >
        <SpookGhost
          :light="!hass.themes.darkMode"
          mood="looking"
          :size="84"
          class="shrink-0 max-sm:hidden"
        />
        <div class="min-w-0 flex-1">
          <h2
            class="font-display text-[22px] leading-tight font-bold text-highlighted"
          >
            {{ t("xray.hero.title") }}
          </h2>
          <p class="mt-1.5 max-w-165 text-sm leading-relaxed text-muted">
            {{
              t("xray.hero.text", {
                count: home.noRoom.length,
                total: home.counts.devices,
              })
            }}
          </p>
        </div>
        <div class="flex shrink-0 flex-col gap-2">
          <UButton
            to="/xray/no-room"
            icon="i-mdi-arrow-right"
            size="lg"
            :label="t('xray.hero.show', { count: home.noRoom.length })"
            data-xray-hero-show
          />
          <UButton
            :href="AREAS_PATH"
            external
            color="neutral"
            variant="outline"
            size="lg"
            icon="i-mdi-open-in-new"
            :label="t('xray.no_room.open_areas')"
            @click="openAreas"
          />
        </div>
      </section>
    </div>

    <slot v-if="view === 'list'" />

    <!--
      The groups above the house, never beside it: the house needs the width
      to be read. The page scrolls when the height runs out.
    -->
    <div v-else class="flex flex-col gap-4 lg:flex-1">
      <section
        class="xray-corner"
        :aria-label="t('xray.corner.label', { count: home.noRoom.length })"
        data-xray-hero-groups
      >
        <div
          class="flex items-center gap-2 text-[15px] font-semibold text-(--xray-highlighted)"
        >
          <UIcon
            name="i-mdi-help-circle-outline"
            class="size-4.5 text-(--xray-dimmed)"
          />
          {{ t("xray.corner.title") }}
          <span class="ms-auto tabular-nums">{{ home.noRoom.length }}</span>
        </div>
        <p class="mt-1 mb-3 text-[13px] text-(--xray-muted)">
          {{ t("xray.hero.groups_text") }}
        </p>
        <ul
          class="grid gap-x-5 gap-y-4 sm:grid-cols-[repeat(auto-fill,minmax(13rem,1fr))]"
        >
          <li
            v-for="group in groups"
            :key="group.name ?? ''"
            :aria-label="
              t('xray.no_room.group_label', {
                integration: group.name ?? t('xray.no_room.everything_else'),
                count: group.items.length,
              })
            "
            data-xray-hero-group
          >
            <div
              class="mb-2 flex items-center gap-2 text-[13px] text-(--xray-text)"
            >
              <span class="min-w-0 truncate">
                {{ group.name ?? t("xray.no_room.everything_else") }}
              </span>
              <span
                class="ms-auto font-semibold text-(--xray-highlighted) tabular-nums"
              >
                {{ group.items.length }}
              </span>
            </div>
            <div class="flex flex-wrap gap-[5px]" aria-hidden="true">
              <span
                v-for="device in group.items.slice(0, SQUARES)"
                :key="device.id"
                class="xray-square"
                :data-mark="device.mark"
              />
            </div>
          </li>
        </ul>
      </section>

      <div
        class="flex min-h-0 flex-col overflow-hidden rounded-2xl border border-(--xray-border) lg:min-h-120 lg:flex-1"
        data-xray-hero-picture
      >
        <slot />
      </div>
    </div>
  </div>
</template>

<style scoped>
.xray-hero {
  background:
    radial-gradient(
      50% 120% at 8% 0%,
      color-mix(in oklab, var(--xray-primary) 12%, transparent),
      transparent 70%
    ),
    var(--xray-panel);
  box-shadow: var(--xray-shadow);
}
</style>
