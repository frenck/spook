<script setup lang="ts">
/**
 * Beside the Who uses it lens, in words: how many things something uses,
 * the places of the home by kind, the things used the most, and the ones
 * found nowhere. Then what I could not read, or am not sure of: a count
 * that is not there may be one of those.
 *
 * It only shows. Nothing here leads to removing anything: found nowhere is
 * not the same as unused.
 */
import type { XrayUnsurePlace } from "@spook/shared/websocket/xray-usage-counts";
import { computed } from "vue";
import { nameOf } from "../../browser-dashboard";
import { useStrings } from "../../composables/strings";
import { useHass } from "../../hass";
import { focusPath } from "../../xray-focus";
import type { UsesHome } from "../../xray-uses";
import {
  ghostSentence,
  kindName,
  kindsIn,
  placeName,
  someNames,
  thingSentence,
  thingTitle,
} from "../../xray-uses-words";
import SpookGhost from "../SpookGhost.vue";

const props = defineProps<{
  reading: UsesHome;
  /** Beside the list: links open the list there. */
  inList?: boolean;
}>();
const t = useStrings();
const hass = useHass();

const language = computed(() => hass.value.language || "en");
const ghost = computed(() => ghostSentence(props.reading, t));
const kinds = computed(() => kindsIn(props.reading.kinds));

const names = (all: readonly string[]) => someNames(all, language.value, t);

/**
 * A dashboard by the name the sidebar shows, not its address or the title
 * inside its configuration. One this person cannot open has no panel: then
 * what it was called is all there is.
 */
const dashboardName = (path: string, fallback = path) => {
  const panel = hass.value.panels[path];
  return panel ? nameOf(panel, hass.value.localize) : fallback;
};

/** A place with its kind, a dashboard the way the sidebar names it. */
const placeNames = (places: readonly XrayUnsurePlace[]) =>
  names(
    places.map((place) =>
      placeName(
        place.kind === "dashboard"
          ? { kind: place.kind, name: dashboardName(place.id, place.name) }
          : place,
        t,
      ),
    ),
  );

const dashboardNames = (paths: readonly string[]) =>
  names(
    paths.map((path) =>
      placeName({ kind: "dashboard", name: dashboardName(path) }, t),
    ),
  );

/** What I could not read, or am not sure of: each a row, only when it is so. */
const doubts = computed(() => {
  const { unsure, notLoaded, disabled, dashboardsNotLoaded, dashboardsDrawn } =
    props.reading;
  const rows: { key: string; icon: string; title: string; text: string }[] = [];

  if (unsure.length > 0) {
    rows.push({
      key: "unsure",
      icon: "i-mdi-help",
      title: t("xray.uses.side.unsure", { count: unsure.length }),
      text: t("xray.uses.side.unsure_text", {
        names: placeNames(unsure),
      }),
    });
  }
  if (notLoaded.length > 0) {
    rows.push({
      key: "not_loaded",
      icon: "i-mdi-eye-off-outline",
      title: t("xray.uses.side.not_loaded", { count: notLoaded.length }),
      text: t("xray.uses.side.not_loaded_text", {
        names: placeNames(notLoaded),
      }),
    });
  }
  if (dashboardsNotLoaded.length > 0) {
    rows.push({
      key: "dashboards",
      icon: "i-mdi-view-dashboard-outline",
      title: t("xray.uses.side.dashboards", {
        count: dashboardsNotLoaded.length,
      }),
      text: t("xray.uses.side.dashboards_text", {
        names: dashboardNames(dashboardsNotLoaded),
      }),
    });
  }
  if (dashboardsDrawn.length > 0) {
    rows.push({
      key: "drawn",
      icon: "i-mdi-view-dashboard-variant-outline",
      title: t("xray.uses.side.drawn", { count: dashboardsDrawn.length }),
      text: t("xray.uses.side.drawn_text", {
        names: dashboardNames(dashboardsDrawn),
      }),
    });
  }
  if (disabled > 0) {
    rows.push({
      key: "disabled",
      icon: "i-mdi-pause-circle-outline",
      title: t("xray.uses.side.disabled", { count: disabled }),
      text: t("xray.uses.side.disabled_text"),
    });
  }
  return rows;
});

const query = computed(() => ({
  view: props.inList ? "list" : "picture",
  lens: "who_uses",
}));
</script>

<template>
  <aside class="flex flex-col gap-6 p-5 sm:p-6" data-xray-uses-side>
    <header>
      <h2 class="font-display text-2xl font-bold text-highlighted">
        {{ t("xray.uses.side.title") }}
      </h2>
      <p class="mt-1 text-sm text-muted" data-xray-uses-lead>
        {{
          t("xray.uses.side.lead", {
            devices: reading.devices,
            used: reading.used,
          })
        }}
      </p>
    </header>

    <div
      class="flex items-center gap-3.5 rounded-xl border border-default bg-muted p-4"
      data-xray-uses-say
    >
      <SpookGhost :light="!hass.themes.darkMode" mood="happy" :size="58" />
      <p class="text-[13.5px] leading-snug text-default">{{ ghost }}</p>
    </div>

    <ul v-if="kinds.length > 0" class="grid grid-cols-3 gap-2">
      <li
        v-for="item in kinds"
        :key="item.kind"
        class="rounded-xl border border-default p-3"
        :data-xray-uses-kind="item.kind"
      >
        <span
          class="block font-display text-2xl leading-none font-bold text-highlighted"
        >
          {{ item.count }}
        </span>
        <span class="mt-1.5 block text-[12px] text-muted">
          {{ kindName(item.kind, t) }}
        </span>
      </li>
    </ul>

    <section v-if="reading.most.length > 0">
      <h3
        class="mb-1 text-[10.5px] font-bold tracking-[0.09em] text-dimmed uppercase"
      >
        {{ t("xray.uses.side.most_title") }}
      </h3>
      <ul class="divide-y divide-default">
        <li
          v-for="thing in reading.most"
          :key="thing.device.id"
          data-xray-uses-most
        >
          <RouterLink
            :to="{ path: focusPath(thing.device.id), query }"
            class="group flex items-center gap-3 py-2.5 focus-visible:outline-2 focus-visible:outline-primary"
          >
            <span
              class="xray-uses-icon grid size-7.5 shrink-0 place-items-center rounded-lg"
              aria-hidden="true"
            >
              <UIcon :name="thing.icon" class="size-4" />
            </span>
            <span class="min-w-0 flex-1 text-[13px] leading-snug">
              <strong class="block font-semibold text-highlighted">
                {{ thingTitle(thing, t) }}
              </strong>
              <span class="text-muted">
                {{ thingSentence(thing, language, t) }}
              </span>
            </span>
            <UIcon
              name="i-mdi-chevron-right"
              class="size-4 shrink-0 text-dimmed group-hover:text-default"
            />
          </RouterLink>
        </li>
      </ul>
    </section>

    <!-- Neutral, and no way to remove anything: found nowhere is not unused. -->
    <section v-if="reading.nowhere.length > 0" data-xray-uses-nowhere>
      <h3
        class="mb-1 text-[10.5px] font-bold tracking-[0.09em] text-dimmed uppercase"
      >
        {{ t("xray.uses.side.nowhere_title") }}
      </h3>
      <div class="flex items-start gap-3 py-2.5">
        <span
          class="grid size-7.5 shrink-0 place-items-center rounded-lg border border-dashed border-accented text-dimmed"
          aria-hidden="true"
        >
          <UIcon name="i-mdi-help-circle-outline" class="size-4" />
        </span>
        <span class="min-w-0 flex-1 text-[13px] leading-snug">
          <strong class="block font-semibold text-highlighted">
            {{
              t("xray.uses.side.nowhere_count", {
                count: reading.nowhere.length,
              })
            }}
          </strong>
          <span class="text-muted">
            {{
              t("xray.uses.side.nowhere_names", {
                names: names(reading.nowhere.map((thing) => thing.device.name)),
              })
            }}
            {{ t("xray.uses.side.nowhere_short") }}
          </span>
        </span>
      </div>
    </section>

    <section v-if="doubts.length > 0">
      <h3
        class="mb-1 text-[10.5px] font-bold tracking-[0.09em] text-dimmed uppercase"
      >
        {{ t("xray.uses.side.unsure_title") }}
      </h3>
      <ul class="divide-y divide-default">
        <li
          v-for="doubt in doubts"
          :key="doubt.key"
          class="flex items-start gap-3 py-2.5"
          :data-xray-uses-doubt="doubt.key"
        >
          <span
            class="grid size-7.5 shrink-0 place-items-center rounded-lg bg-elevated text-muted"
            aria-hidden="true"
          >
            <UIcon :name="doubt.icon" class="size-4" />
          </span>
          <span class="min-w-0 flex-1 text-[13px] leading-snug">
            <strong class="block font-semibold text-highlighted">
              {{ doubt.title }}
            </strong>
            <span class="text-muted">{{ doubt.text }}</span>
          </span>
        </li>
      </ul>
    </section>

    <p
      class="rounded-xl border border-dashed border-accented px-4 py-3 text-[12px] leading-snug text-dimmed"
    >
      <strong class="font-semibold text-muted">
        {{ t("xray.uses.side.count_title") }}
      </strong>
      {{ t("xray.uses.side.count_text") }}
    </p>
  </aside>
</template>
