<script setup lang="ts">
/**
 * The devices of Always on, in words: what is always on, biggest first,
 * the small ones folded into one row, what somebody said is meant to be
 * on, and what I cannot tell yet, with the reason. Of the whole home, or
 * of one room.
 *
 * I cannot see what is behind a plug, so I never sort devices into
 * "belongs on" by name or kind. The person says it, on the device's own
 * page. Here the lists stay calm: facts only.
 */
import { computed } from "vue";
import { useRoute } from "vue-router";
import { useStrings } from "../../composables/strings";
import { keptQuery } from "../../composables/xray-lens";
import { useHass } from "../../hass";
import {
  devicesIn,
  foldSmall,
  FOLD_UNDER,
  type AlwaysOnDevice,
  type AlwaysOnHome,
} from "../../xray-always-on";
import { deviceRowPieces, wattsText } from "../../xray-always-on-words";
import { focusPath } from "../../xray-focus";

const props = defineProps<{
  reading: AlwaysOnHome;
  /** Only the devices of this area; all of them without. */
  areaId?: string;
}>();

const t = useStrings();
const route = useRoute();
const hass = useHass();

const language = computed(() => hass.value.language || "en");

const rowsOf = (list: readonly AlwaysOnDevice[]) =>
  list.map((device) => ({
    device,
    title:
      props.areaId === undefined && device.area
        ? t("xray.energy.always_on.device_in", {
            device: device.name,
            area: device.area,
          })
        : device.name,
    pieces: deviceRowPieces(device, language.value, t),
    link: { path: focusPath(device.id), query: keptQuery(route.query) },
  }));

const alwaysOn = computed(() =>
  foldSmall(devicesIn(props.reading.alwaysOn, props.areaId)),
);

/** The small ones in one row: how many, and where. */
const folded = computed(() => {
  const small = alwaysOn.value.folded;
  if (small.length === 0) {
    return undefined;
  }
  // In a room, its devices by name; on the whole home, their rooms.
  const names =
    props.areaId === undefined
      ? small.map((device) => device.area ?? t("xray.corner.title"))
      : small.map((device) => device.name);
  return {
    title: t("xray.energy.always_on.folded", {
      count: small.length,
      watts: wattsText(FOLD_UNDER, language.value),
    }),
    text: [...new Set(names)].join(", "),
  };
});

const sections = computed(() =>
  [
    {
      key: "always_on",
      title: t("xray.energy.always_on.devices_title"),
      count: alwaysOn.value.shown.length + alwaysOn.value.folded.length,
      rows: rowsOf(alwaysOn.value.shown),
    },
    {
      key: "meant_on",
      title: t("xray.energy.always_on.meant_title"),
      rows: rowsOf(devicesIn(props.reading.meantOn, props.areaId)),
    },
    {
      key: "cannot_tell",
      title: t("xray.energy.always_on.cannot_tell_title"),
      rows: rowsOf(devicesIn(props.reading.cannotTell, props.areaId)),
    },
  ]
    .map((section) => ({
      ...section,
      count: section.count ?? section.rows.length,
    }))
    .filter((section) => section.count > 0),
);

const hasCannotTell = computed(() =>
  sections.value.some((section) => section.key === "cannot_tell"),
);
</script>

<template>
  <template v-for="section in sections" :key="section.key">
    <!-- What I cannot place goes between what is meant to be on and what
         I cannot tell yet: it is about the home, not a device. -->
    <slot v-if="section.key === 'cannot_tell'" name="before-cannot-tell" />

    <section :data-xray-always-on-section="section.key">
      <h3
        class="mb-1 flex items-baseline justify-between text-[13px] font-semibold text-highlighted"
      >
        {{ section.title }}
        <span class="font-normal text-muted">{{ section.count }}</span>
      </h3>
      <ul class="divide-y divide-default">
        <li
          v-for="row in section.rows"
          :key="row.device.id"
          :data-xray-always-on-device="row.device.id"
        >
          <RouterLink
            :to="row.link"
            class="group flex items-center gap-3 py-2.5 focus-visible:outline-2 focus-visible:outline-primary"
          >
            <span
              class="grid size-7.5 shrink-0 place-items-center rounded-lg border"
              :class="{
                'border-(--xray-always)/40 bg-(--xray-always-soft) text-(--xray-always)':
                  section.key === 'always_on',
                'border-success/40 bg-success/10 text-success':
                  section.key === 'meant_on',
                'border-warning/40 bg-warning/10 text-warning':
                  section.key === 'cannot_tell',
              }"
              aria-hidden="true"
            >
              <UIcon :name="row.device.icon" class="size-4" />
            </span>
            <span class="min-w-0 flex-1 text-[13px] leading-snug">
              <strong class="block font-semibold text-highlighted">
                {{ row.title }}
              </strong>
              <span class="text-muted" data-xray-always-on-row>
                <template v-for="(piece, index) in row.pieces" :key="index">
                  <span
                    v-if="piece.watts"
                    class="font-semibold text-(--xray-always) tabular-nums"
                    data-xray-always-on-watts
                    >{{ piece.text }}</span><template v-else>{{
                    piece.text
                  }}</template>
                </template>
              </span>
            </span>
            <UIcon
              name="i-mdi-chevron-right"
              class="size-4 shrink-0 text-dimmed group-hover:text-default"
            />
          </RouterLink>
        </li>
        <li
          v-if="section.key === 'always_on' && folded"
          class="flex items-center gap-3 py-2.5"
          data-xray-always-on-folded
        >
          <span
            class="grid size-7.5 shrink-0 place-items-center rounded-lg border border-dashed border-accented text-muted"
            aria-hidden="true"
          >
            <UIcon name="i-mdi-dots-horizontal" class="size-4" />
          </span>
          <span class="min-w-0 flex-1 text-[13px] leading-snug">
            <strong class="block font-semibold text-highlighted">
              {{ folded.title }}
            </strong>
            <span class="text-muted">{{ folded.text }}</span>
          </span>
        </li>
      </ul>
    </section>
  </template>

  <!-- Without anything I cannot tell, what I cannot place still shows. -->
  <slot v-if="!hasCannotTell" name="before-cannot-tell" />
</template>
