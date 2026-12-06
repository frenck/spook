<script setup lang="ts">
/**
 * What I could not read in this home, or am not sure of: a row each, only
 * when it is so. A count that is not there may be one of those. The same
 * rows beside the whole home and beside one device: they are about the
 * whole home either way, never about one thing.
 */
import type { XrayUnsurePlace } from "@spook/shared/websocket/xray-usage-counts";
import { computed } from "vue";
import { nameOf } from "../../browser-dashboard";
import { useStrings } from "../../composables/strings";
import { useHass } from "../../hass";
import type { NotReadHome } from "../../xray-uses";
import { placeName, someNames } from "../../xray-uses-words";

const props = defineProps<{
  notRead: NotReadHome;
  title: string;
  /** A line under the title, when the rows need one. */
  lead?: string;
}>();
const t = useStrings();
const hass = useHass();

const language = computed(() => hass.value.language || "en");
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

const doubts = computed(() => {
  const { unsure, notLoaded, disabled, dashboardsNotLoaded, dashboardsDrawn } =
    props.notRead;
  const rows: { key: string; icon: string; title: string; text: string }[] = [];

  if (unsure.length > 0) {
    rows.push({
      key: "unsure",
      icon: "i-mdi-help",
      title: t("xray.uses.side.unsure", { count: unsure.length }),
      text: t("xray.uses.side.unsure_text", { names: placeNames(unsure) }),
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
</script>

<template>
  <section v-if="doubts.length > 0" data-xray-uses-doubts>
    <h3
      class="mb-1 text-[10.5px] font-bold tracking-[0.09em] text-dimmed uppercase"
    >
      {{ title }}
    </h3>
    <p v-if="lead" class="mb-1 text-[12.5px] leading-snug text-muted">
      {{ lead }}
    </p>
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
</template>
