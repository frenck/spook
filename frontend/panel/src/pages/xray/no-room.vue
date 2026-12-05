<script setup lang="ts">
/**
 * No room yet: the devices X-ray cannot draw in the house, grouped by the
 * integration that brought them in. Each row opens the device in Home
 * Assistant, where its area is set. Nothing is edited from here.
 *
 * Followed live: a device that gets a room leaves the list by itself, and
 * the place in the list is kept, also across the trip to Home Assistant.
 */
import { computed, useTemplateRef } from "vue";
import { useRoute } from "vue-router";
import SpookGhost from "../../components/SpookGhost.vue";
import XrayNoRoomSide from "../../components/xray/XrayNoRoomSide.vue";
import XrayProblem from "../../components/xray/XrayProblem.vue";
import { useStrings } from "../../composables/strings";
import { keptQuery } from "../../composables/xray-lens";
import { useKeptPlace, useXrayNoRoom } from "../../composables/xray-no-room";
import { navigateInHomeAssistant, useHass } from "../../hass";
import { deviceIcon } from "../../xray-area-icons";
import {
  devicePath,
  groupByIntegration,
  rowsOf,
  sentenceOf,
  type NoRoomRow,
} from "../../xray-no-room";
import { focusPath } from "../../xray-focus";
import { XRAY_ICON } from "../../spook-icons";

const t = useStrings();
const route = useRoute();
// Back where it came from: the lens and the view it was in.
const wholeHome = computed(() => ({
  path: "/xray",
  query: keptQuery(route.query),
}));
const hass = useHass();
const { noRoom, problem, retrying, retry } = useXrayNoRoom();

/** How many integrations get a group of their own, before the rest. */
const NAMED_GROUPS = 8;

const rows = computed(() => (noRoom.value ? rowsOf(noRoom.value) : undefined));

const groups = computed(() =>
  rows.value
    ? groupByIntegration(rows.value, NAMED_GROUPS, hass.value.language)
    : [],
);

/** The rows in the order they show, for the place in the list. */
const order = computed(() =>
  groups.value.flatMap((group) => group.items.map((row) => row.id)),
);

const list = useTemplateRef<HTMLElement>("list");
const { leaving } = useKeptPlace(list, () =>
  rows.value ? order.value : undefined,
);

// Area names from Home Assistant itself: a renamed room reads right at
// once, without asking X-ray again.
const areaName = (areaId: string): string =>
  hass.value.areas?.[areaId]?.name ?? areaId;

const sentence = (row: NoRoomRow): string => sentenceOf(row, t, areaName);

interface Badge {
  tone: "bad" | "warn" | "plain";
  icon: string;
  text: string;
}

/**
 * What needs a look, with the icon and the words of the list. One mark at
 * most, like the square in the picture: none for a device that is fine.
 */
const badgesOf = (row: NoRoomRow): Badge[] => {
  switch (row.mark) {
    case "unreachable":
      return [
        {
          tone: "bad",
          icon: "i-mdi-lan-disconnect",
          text: t("xray.list.badge.unreachable"),
        },
      ];
    case "low":
      return [
        {
          tone: "warn",
          icon: "i-mdi-battery-alert-variant-outline",
          text:
            row.battery === null
              ? t("xray.list.badge.low")
              : t("xray.list.badge.level", { level: row.battery }),
        },
      ];
    case "off":
      return [
        {
          tone: "plain",
          icon: "i-mdi-power-plug-off-outline",
          text: t("xray.no_room.off"),
        },
      ];
    default:
      return [];
  }
};

const give = (event: MouseEvent, row: NoRoomRow) => {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) {
    return;
  }

  leaving(row.id);
  if (navigateInHomeAssistant(devicePath(row.id))) {
    event.preventDefault();
  }
};
</script>

<template>
  <div class="xray flex min-h-0 flex-1 flex-col" data-xray-page>
    <XrayProblem
      v-if="problem"
      :problem="problem"
      :retrying="retrying"
      @retry="retry"
    />

    <div
      v-else-if="!rows"
      class="flex flex-1 flex-col items-center justify-center gap-4 px-6 py-16 text-center"
      role="status"
      data-xray-loading
    >
      <SpookGhost :light="!hass.themes.darkMode" mood="looking" :size="72" />
      <p class="text-sm text-muted">{{ t("xray.loading") }}</p>
    </div>

    <div v-else class="flex min-h-0 flex-1 flex-col lg:flex-row">
      <section
        ref="list"
        class="xray-canvas xray-backdrop min-h-0 flex-1 px-4 pt-4 pb-10 sm:px-6 lg:overflow-y-auto"
        data-xray-no-room
      >
        <nav
          class="xray-float inline-flex h-11 items-center gap-2 px-3.5 text-sm"
          :aria-label="t('xray.no_room.where')"
        >
          <RouterLink
            :to="wholeHome"
            class="flex items-center gap-1.5 text-(--xray-muted) hover:text-(--xray-highlighted)"
          >
            <UIcon name="i-mdi-home-outline" class="size-4" />
            {{ t("xray.whole_home") }}
          </RouterLink>
          <UIcon
            name="i-mdi-chevron-right"
            class="size-4 text-(--xray-dimmed)"
          />
          <span
            class="font-semibold text-(--xray-highlighted)"
            aria-current="page"
          >
            {{ t("xray.corner.title") }}
          </span>
        </nav>

        <div
          v-if="rows.length === 0"
          class="mx-auto flex max-w-110 flex-col items-center gap-3 px-2 py-20 text-center"
          data-xray-no-room-done
        >
          <SpookGhost
            :light="!hass.themes.darkMode"
            mood="celebrating"
            :size="80"
          />
          <h1
            class="font-display text-xl font-bold text-highlighted outline-none"
            tabindex="-1"
            data-no-room-done
          >
            {{ t("xray.no_room.done_title") }}
          </h1>
          <p class="text-sm text-muted">{{ t("xray.no_room.done_text") }}</p>
          <UButton
            :to="wholeHome"
            icon="i-mdi-arrow-left"
            class="mt-2"
            :label="t('xray.no_room.back')"
          />
        </div>

        <div v-else class="mt-6 max-w-205">
          <h1
            class="flex items-baseline gap-2.5 font-display text-[22px] font-bold text-highlighted"
            :aria-label="t('xray.corner.label', { count: rows.length })"
          >
            {{ t("xray.corner.title") }}
            <span class="text-base font-semibold text-dimmed tabular-nums">
              {{ rows.length }}
            </span>
          </h1>
          <p class="mt-1 text-sm text-muted">{{ t("xray.no_room.intro") }}</p>

          <section
            v-for="group in groups"
            :key="group.name ?? ''"
            class="mt-5"
            data-xray-no-room-group
          >
            <h2
              class="mb-1.5 flex items-baseline gap-2 text-[10.5px] font-bold tracking-[0.09em] text-dimmed uppercase"
              :aria-label="
                t('xray.no_room.group_label', {
                  integration: group.name ?? t('xray.no_room.everything_else'),
                  count: group.items.length,
                })
              "
            >
              {{ group.name ?? t("xray.no_room.everything_else") }}
              <span
                class="text-xs font-medium tracking-normal normal-case tabular-nums"
              >
                {{ group.items.length }}
              </span>
            </h2>

            <ul class="flex flex-col gap-1.5">
              <li
                v-for="row in group.items"
                :key="row.id"
                class="flex items-stretch gap-1.5"
              >
                <a
                  :href="devicePath(row.id)"
                  class="group flex min-w-0 flex-1 items-center gap-3 rounded-xl border border-(--xray-border) bg-(--xray-panel) px-3 py-2.5 transition-colors hover:border-(--xray-border-2) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                  :class="{ 'opacity-75': row.off }"
                  :data-no-room-row="row.id"
                  :data-off="row.off || undefined"
                  :data-mark="row.mark"
                  :aria-label="
                    t('xray.no_room.give_label', { device: row.name })
                  "
                  :aria-describedby="`no-room-${row.id}`"
                  @click="give($event, row)"
                >
                  <span
                    class="grid size-9 shrink-0 place-items-center rounded-[10px] border border-(--xray-border) bg-(--xray-panel-2) text-(--xray-muted)"
                    :class="{ 'border-dashed': row.off }"
                  >
                    <UIcon :name="deviceIcon(row)" class="size-4.5" />
                  </span>

                  <span :id="`no-room-${row.id}`" class="min-w-0 flex-1">
                    <span class="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <strong
                        class="text-[13.5px] font-semibold break-words text-highlighted"
                      >
                        {{ row.name }}
                      </strong>
                      <span
                        v-for="badge in badgesOf(row)"
                        :key="badge.tone"
                        class="xray-tag"
                        :data-tone="badge.tone"
                        :data-badge="row.mark"
                      >
                        <UIcon :name="badge.icon" class="size-3" />
                        {{ badge.text }}
                      </span>
                    </span>
                    <span
                      v-if="sentence(row)"
                      class="mt-0.5 block text-xs text-muted"
                    >
                      {{ sentence(row) }}
                    </span>
                  </span>

                  <span
                    class="flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-(--xray-border-2) px-2.5 text-[12.5px] font-medium text-(--xray-highlighted) group-hover:bg-(--xray-panel-2)"
                    aria-hidden="true"
                  >
                    <UIcon name="i-mdi-open-in-new" class="size-3.5" />
                    <span class="max-sm:hidden">
                      {{ t("xray.no_room.give") }}
                    </span>
                  </span>
                </a>
                <RouterLink
                  :to="{
                    path: focusPath(row.id),
                    query: keptQuery(route.query),
                  }"
                  class="grid w-11 shrink-0 place-items-center rounded-xl border border-(--xray-border) bg-(--xray-panel) text-(--xray-muted) transition-colors hover:border-(--xray-border-2) hover:text-(--xray-highlighted) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                  :aria-label="t('xray.no_room.way_home', { device: row.name })"
                  :title="t('xray.no_room.way_home', { device: row.name })"
                  :data-no-room-focus="row.id"
                >
                  <UIcon :name="XRAY_ICON" class="size-4.5" />
                </RouterLink>
              </li>
            </ul>
          </section>
        </div>
      </section>

      <XrayNoRoomSide
        class="border-t border-default bg-default lg:w-85 lg:shrink-0 lg:overflow-y-auto lg:border-t-0 lg:border-l"
        :rows="rows"
      />
    </div>
  </div>
</template>
