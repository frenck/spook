<script setup lang="ts">
/**
 * Beside the picture: what it shows, in words. The numbers of the home, and
 * what is worth a look. Only what the overview says, nothing asked extra.
 */
import { computed } from "vue";
import type { RouteLocationRaw } from "vue-router";
import { useHass } from "../../hass";
import { useStrings } from "../../composables/strings";
import type { Home, Noted } from "../../xray";
import SpookGhost from "../SpookGhost.vue";
import XrayFloorOutside from "./XrayFloorOutside.vue";

const props = defineProps<{
  home: Home;
  /**
   * On a floor's page: the home is only this floor. What is not reachable
   * or low opens Problems on this floor, its switched off this floor's list.
   */
  floorId?: string;
}>();
const t = useStrings();
const hass = useHass();

const floor = computed(() =>
  props.floorId
    ? props.home.floors.find((each) => each.id === props.floorId)
    : undefined,
);

/** How many things a row names before it counts the rest. */
const NAMED = 3;

const number = computed(
  () => new Intl.NumberFormat(hass.value.language || "en"),
);

// A number the home does not have, like entities on a floor, is left out:
// never a zero or a gap where it was.
const glance = computed(() =>
  (["floors", "areas", "devices", "entities", "hubs", "services"] as const)
    .map((key) => ({ key, value: props.home.counts[key] }))
    .filter(
      (each): each is { key: typeof each.key; value: number } =>
        each.value !== null,
    )
    .map(({ key, value }) => ({
      key,
      count: number.value.format(value),
      label: t(`xray.side.${key}`),
    })),
);

/** Names in a row, in the language of the moment: a few, then how many more. */
const sentence = (names: string[]): string => {
  const list = new Intl.ListFormat(hass.value.language || "en", {
    type: "unit",
  }).format(names.slice(0, NAMED));
  return names.length > NAMED
    ? t("xray.side.list_more", { list, count: names.length - NAMED })
    : t("xray.side.list", { list });
};

const where = ({ device, area }: Noted): string =>
  area
    ? t("xray.side.in_area", { device: device.name, area: area.name })
    : t("xray.side.in_no_room", { device: device.name });

const level = ({ device }: Noted): string =>
  device.battery === null
    ? device.name
    : t("xray.side.at_level", { device: device.name, level: device.battery });

interface Row {
  key: string;
  icon: string;
  tone: "bad" | "warn" | "neutral";
  title: string;
  text: string;
  /** Where the devices it counts are: a count always leads to what it counts. */
  to?: RouteLocationRaw;
  /** What a link is called: its title first, then where it goes. */
  label?: string;
}

/** Problems, showing only this kind: on this floor, or the whole home. */
const problemsOf = (filter: "unreachable" | "low"): RouteLocationRaw => ({
  path: props.floorId
    ? `/xray/floor/${encodeURIComponent(props.floorId)}`
    : "/xray",
  query: { lens: "problems", filter },
});

const worthALook = computed((): Row[] => {
  const home = props.home;
  const rows: Row[] = [];
  if (home.unreachable.length > 0) {
    rows.push({
      key: "unreachable",
      icon: "i-mdi-lan-disconnect",
      tone: "bad",
      title: t("xray.side.unreachable", { count: home.unreachable.length }),
      text: sentence(home.unreachable.map(where)),
      to: problemsOf("unreachable"),
      label: t("xray.side.unreachable_link", {
        count: home.unreachable.length,
      }),
    });
  }
  if (home.low.length > 0) {
    rows.push({
      key: "low",
      icon: "i-mdi-battery-alert-variant-outline",
      tone: "warn",
      title: t("xray.side.low", { count: home.low.length }),
      text: sentence(home.low.map(level)),
      to: problemsOf("low"),
      label: t("xray.side.low_link", { count: home.low.length }),
    });
  }
  if (home.noRoom.length > 0) {
    rows.push({
      key: "no_room",
      icon: "i-mdi-help-circle-outline",
      tone: "neutral",
      title: t("xray.side.no_room", { count: home.noRoom.length }),
      text: t("xray.side.no_room_text", { count: home.noRoom.length }),
      to: "/xray/no-room",
    });
  }
  if (home.off > 0) {
    rows.push({
      key: "off",
      icon: "i-mdi-power-plug-off-outline",
      tone: "neutral",
      title: t("xray.side.off", { count: home.off }),
      text: t("xray.side.off_text", { count: home.off }),
      // Problems has no switched off: that is no problem. The list shows
      // only them, in their rooms, for this visit.
      to: {
        path: props.floorId
          ? `/xray/floor/${encodeURIComponent(props.floorId)}`
          : "/xray",
        query: { view: "list", mark: "off" },
      },
      label: t("xray.side.off_link", { count: home.off }),
    });
  }
  return rows;
});

const BUBBLES = {
  bad: "bg-error/12 text-error",
  warn: "bg-warning/12 text-warning",
  neutral: "bg-elevated text-muted",
} as const;
</script>

<template>
  <aside class="flex flex-col gap-6 p-5 sm:p-6" data-xray-side>
    <!-- The greeting is the whole home's: a floor's page names its floor. -->
    <div
      v-if="!floorId"
      class="flex items-center gap-3.5 rounded-xl border border-default bg-muted p-4"
    >
      <SpookGhost :light="!hass.themes.darkMode" mood="waving" :size="58" />
      <p class="text-[13.5px] leading-snug text-default">
        <strong class="block font-semibold text-highlighted">
          {{ t("xray.side.greeting") }}
        </strong>
        {{ t("xray.side.explain") }}
      </p>
    </div>

    <section>
      <h3 class="mb-2.5 text-[13px] font-semibold text-highlighted">
        {{ t("xray.side.glance") }}
      </h3>
      <dl class="grid grid-cols-3 gap-2">
        <div
          v-for="item in glance"
          :key="item.key"
          class="flex flex-col-reverse rounded-lg border border-default bg-muted px-3 py-2.5"
          :data-xray-glance="item.key"
        >
          <dt class="text-xs text-dimmed">{{ item.label }}</dt>
          <dd class="font-display text-xl font-semibold text-highlighted">
            {{ item.count }}
          </dd>
        </div>
      </dl>
    </section>

    <section v-if="worthALook.length > 0">
      <h3 class="mb-1 text-[13px] font-semibold text-highlighted">
        {{ t("xray.side.worth_a_look") }}
      </h3>
      <ul class="divide-y divide-default">
        <li v-for="row in worthALook" :key="row.key" :data-xray-look="row.key">
          <component
            :is="row.to ? 'RouterLink' : 'div'"
            :to="row.to"
            :aria-label="row.label"
            :aria-describedby="row.label ? `xray-look-${row.key}` : undefined"
            class="flex items-start gap-3 py-3"
            :class="
              row.to
                ? 'group rounded-md hover:bg-elevated/50 focus-visible:outline-2 focus-visible:outline-primary'
                : ''
            "
          >
            <span
              class="grid size-7.5 shrink-0 place-items-center rounded-lg"
              :class="BUBBLES[row.tone]"
            >
              <UIcon :name="row.icon" class="size-4" />
            </span>
            <span class="min-w-0 flex-1 text-[13px] leading-snug">
              <strong class="block font-semibold text-highlighted">
                {{ row.title }}
              </strong>
              <span :id="`xray-look-${row.key}`" class="text-muted">
                {{ row.text }}
              </span>
            </span>
            <UIcon
              v-if="row.to"
              name="i-mdi-chevron-right"
              class="mt-2 size-4 shrink-0 text-dimmed group-hover:text-default"
            />
          </component>
        </li>
      </ul>
    </section>

    <XrayFloorOutside v-if="floor" :floor="floor" />

    <p
      v-if="home.counts.services > 0"
      class="border-t border-default pt-4 text-[12px] text-dimmed"
      data-xray-services
    >
      {{ t("xray.side.services_text", { count: home.counts.services }) }}
    </p>
  </aside>
</template>
