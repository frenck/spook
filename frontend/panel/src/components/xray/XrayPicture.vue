<script setup lang="ts">
/**
 * The picture of the whole home: the house or the one roof, the areas in
 * it, and what stands beside it. Dragged, zoomed and fitted by hand; it
 * never moves on its own.
 *
 * On top of it, where it does not move along: where you are, zoom, and the
 * legend.
 *
 * A lens draws its own on the same house: its tiles, the corner of No room
 * yet, what goes over all of them, and its legend, each in a slot. Without
 * them, the squares of Rooms.
 */
import { computed, onBeforeUnmount, useTemplateRef, watch } from "vue";
import { useRoute, type RouteLocationRaw } from "vue-router";
import { useHass } from "../../hass";
import { usePanZoom } from "../../composables/pan-zoom";
import { useStrings } from "../../composables/strings";
import { keptQuery } from "../../composables/xray-lens";
import type { DrawnArea, DrawnFloor, Home, Layout, Mark } from "../../xray";
import SpookGhost from "../SpookGhost.vue";
import XrayTile from "./XrayTile.vue";

const props = defineProps<{
  home: Home;
  layout: Layout;
  /** What needs a look in an area, in words. */
  heardOf: (area: DrawnArea) => string[];
  /** What a screen reader hears for No room yet, when a lens says more. */
  cornerLabel?: string;
  /**
   * Where the name of a floor leads, for a lens that has a page per floor.
   * Without, the name is only a name.
   */
  floorTo?: (floor: DrawnFloor) => RouteLocationRaw;
  /**
   * How tall what each tile says is drawn, by area ID. The page lays the
   * house out again with it. A lens whose tiles say nothing leaves it out.
   */
  said?: ReadonlyMap<string, number>;
}>();
const emit = defineEmits<{
  "update:said": [said: ReadonlyMap<string, number>];
}>();
const t = useStrings();
const route = useRoute();
const hass = useHass();

const box = useTemplateRef<HTMLElement>("box");
const size = computed(() => ({
  width: props.layout.width,
  height: props.layout.height,
}));
const {
  transform,
  gliding,
  zoomIn,
  zoomOut,
  fit,
  canZoomIn,
  canZoomOut,
  handlers,
  onClickCapture,
} = usePanZoom(box, size);

// The floor names beside the house are for the eye. A screen reader hears
// the floor with each area instead, where it means something.
const floorOf = computed(
  () =>
    new Map(
      props.home.floors.flatMap((floor) =>
        floor.areas.map((area) => [area.id, floor.name] as const),
      ),
    ),
);

const legend = computed((): { mark: Mark; label: string; text?: string }[] => [
  { mark: "device", label: t("xray.legend.device") },
  {
    mark: "hub",
    label: t("xray.legend.hub"),
    text: t("xray.legend.hub_text"),
  },
  { mark: "unreachable", label: t("xray.legend.unreachable") },
  { mark: "low", label: t("xray.legend.low") },
  { mark: "off", label: t("xray.legend.off") },
]);

// What a tile says wraps, never cut off: measured as drawn, in whatever
// language, and handed to the page. Only a change is handed on, so laying
// the house out again ends here: the tiles keep their widths, the sentences
// their heights. Kept per width, also the ones not drawn right now: a
// garden measured too tall beside the house stays below it, and is not
// put back beside it by how tall it is below.
const world = useTemplateRef<HTMLElement>("world");
let measuring: ResizeObserver | undefined;
const measure = () => {
  const root = world.value;
  if (!root) {
    return;
  }

  const measured = [
    ...root.querySelectorAll<HTMLElement>("[data-xray-say]"),
  ].map((element) => [element.dataset.xraySay!, element.offsetHeight] as const);
  const now = props.said ?? new Map<string, number>();
  if (measured.some(([key, height]) => now.get(key) !== height)) {
    // An area that is gone takes its heights along.
    const drawn = new Set(props.layout.tiles.map((tile) => tile.area.id));
    const kept = [...now].filter(([key]) =>
      drawn.has(key.slice(0, key.lastIndexOf("@"))),
    );
    emit("update:said", new Map([...kept, ...measured]));
  }
};
watch(
  [world, () => props.layout],
  ([root]) => {
    measuring?.disconnect();
    if (!root || props.said === undefined) {
      return;
    }
    if (typeof ResizeObserver === "undefined") {
      return;
    }

    measuring ??= new ResizeObserver(measure);
    for (const element of root.querySelectorAll<HTMLElement>(
      "[data-xray-say]",
    )) {
      measuring.observe(element);
    }
  },
  { flush: "post" },
);
onBeforeUnmount(() => measuring?.disconnect());

const place = (box: {
  x: number;
  y: number;
  width: number;
  height?: number;
}) => ({
  left: `${box.x}px`,
  top: `${box.y}px`,
  width: `${box.width}px`,
  ...(box.height === undefined ? {} : { height: `${box.height}px` }),
});
</script>

<template>
  <div
    ref="box"
    class="xray-canvas relative min-h-90 overflow-hidden select-none"
    tabindex="0"
    role="group"
    :aria-label="t('xray.picture.label')"
    v-on="handlers"
    @click.capture="onClickCapture"
  >
    <div
      ref="world"
      class="xray-world absolute top-0 left-0"
      :class="{ gliding }"
      :style="{
        width: `${layout.width}px`,
        height: `${layout.height}px`,
        transform,
      }"
      data-xray-world
      :data-shape="layout.shape"
    >
      <svg
        class="absolute inset-0"
        :width="layout.width"
        :height="layout.height"
        aria-hidden="true"
      >
        <path
          v-for="(line, index) in layout.lines"
          :key="index"
          class="xray-line"
          :data-kind="line.kind"
          :d="line.d"
        />
      </svg>

      <SpookGhost
        :light="!hass.themes.darkMode"
        class="absolute"
        mood="happy"
        :size="layout.ghost.size"
        :style="{ left: `${layout.ghost.x}px`, top: `${layout.ghost.y}px` }"
      />

      <template v-for="rail in layout.rails" :key="rail.floor.id">
        <RouterLink
          v-if="floorTo"
          :to="floorTo(rail.floor)"
          class="xray-rail absolute left-0 w-26 -translate-y-1/2 text-right hover:underline"
          :style="{ top: `${rail.y}px` }"
          :aria-label="
            t('xray.connections.floor.open', { floor: rail.floor.name })
          "
          :data-xray-floor-link="rail.floor.id"
        >
          {{ rail.floor.name }}
          <small>{{
            t("xray.floor_devices", { count: rail.floor.devices })
          }}</small>
        </RouterLink>
        <div
          v-else
          class="xray-rail absolute left-0 w-26 -translate-y-1/2 text-right"
          :style="{ top: `${rail.y}px` }"
          aria-hidden="true"
        >
          {{ rail.floor.name }}
          <small>{{
            t("xray.floor_devices", { count: rail.floor.devices })
          }}</small>
        </div>
      </template>

      <div
        v-for="empty in layout.emptyFloors"
        :key="empty.floor.id"
        class="absolute flex items-center justify-center rounded-[14px] border border-dashed border-(--xray-border) text-[12px] text-(--xray-dimmed)"
        :style="place(empty)"
      >
        <span class="sr-only">
          {{ t("xray.empty_floor_named", { floor: empty.floor.name }) }}
        </span>
        <span aria-hidden="true">{{ t("xray.empty_floor") }}</span>
      </div>

      <template v-for="tile in layout.tiles" :key="tile.area.id">
        <slot
          name="tile"
          :tile="tile"
          :floor="floorOf.get(tile.area.id)"
          :heard="heardOf(tile.area)"
        >
          <XrayTile
            :tile="tile"
            :floor="floorOf.get(tile.area.id)"
            :heard="heardOf(tile.area)"
          />
        </slot>
      </template>

      <RouterLink
        v-if="layout.corner"
        :to="{ path: '/xray/no-room', query: keptQuery(route.query) }"
        class="xray-corner absolute flex flex-col"
        :style="place(layout.corner)"
        :aria-label="
          cornerLabel ?? t('xray.corner.label', { count: home.noRoom.length })
        "
        draggable="false"
        data-xray-corner
      >
        <span
          class="flex h-5 items-center gap-1.75 text-[13.5px] leading-5 font-semibold text-(--xray-highlighted)"
          aria-hidden="true"
        >
          <UIcon
            name="i-mdi-help-circle-outline"
            class="size-4.5 text-(--xray-muted)"
          />
          {{ t("xray.corner.title") }}
          <span class="xray-count ms-auto">{{ home.noRoom.length }}</span>
        </span>
        <slot name="corner">
          <span class="mt-2.5 flex flex-wrap gap-1.25" aria-hidden="true">
            <span
              v-for="device in home.noRoom"
              :key="device.id"
              class="xray-square"
              :data-mark="device.mark"
            />
          </span>
        </slot>
        <span
          class="mt-auto flex items-center gap-1 pt-2 text-[12px] font-semibold text-(--xray-primary)"
          aria-hidden="true"
        >
          {{ t("xray.corner.give") }}
          <UIcon name="i-mdi-chevron-right" class="size-3.5" />
        </span>
      </RouterLink>

      <div
        v-if="layout.looseHead"
        class="absolute"
        :style="place(layout.looseHead)"
        data-xray-loose
      >
        <p class="xray-head flex items-center gap-1.5">
          <UIcon name="i-mdi-help-circle-outline" class="size-3.5" />
          {{ t("xray.loose.title") }}
          <small v-if="!layout.looseHead.beside" class="ms-1">
            {{ t(`xray.loose.${layout.shape}`) }}
          </small>
        </p>
        <p
          v-if="layout.looseHead.beside"
          class="mt-1 text-[11px] leading-snug text-(--xray-dimmed)"
        >
          {{ t(`xray.loose.${layout.shape}`) }}
        </p>
      </div>

      <p
        v-if="layout.noFloors"
        class="xray-head absolute"
        :style="place(layout.noFloors)"
        data-xray-no-floors
      >
        {{ t("xray.no_floors.title") }}
        <small class="ms-1">{{ t("xray.no_floors.text") }}</small>
      </p>

      <!-- What a lens draws over the house, moving along with it. -->
      <slot name="world" />
    </div>

    <!-- What floats on the picture: it does not move along. -->
    <div
      class="xray-float absolute top-4 left-4 flex h-11 items-center gap-1.5 px-3.5 text-sm font-semibold text-(--xray-highlighted)"
    >
      <UIcon name="i-mdi-home-outline" class="size-4 text-(--xray-dimmed)" />
      {{ t("xray.whole_home") }}
    </div>

    <div
      class="xray-float absolute right-4 bottom-4 flex flex-col p-1"
      @pointerdown.stop
      @wheel.stop
    >
      <UButton
        icon="i-mdi-plus"
        color="neutral"
        variant="ghost"
        :aria-label="t('xray.picture.zoom_in')"
        :disabled="!canZoomIn"
        @click="zoomIn"
      />
      <UButton
        icon="i-mdi-minus"
        color="neutral"
        variant="ghost"
        :aria-label="t('xray.picture.zoom_out')"
        :disabled="!canZoomOut"
        @click="zoomOut"
      />
      <UButton
        icon="i-mdi-fit-to-screen-outline"
        color="neutral"
        variant="ghost"
        :aria-label="t('xray.picture.fit')"
        @click="fit"
      />
    </div>

    <slot name="legend">
      <ul
        class="xray-float absolute bottom-4 left-4 flex max-w-[calc(100%-6rem)] flex-wrap items-center gap-x-2.5 gap-y-1 px-2.5 py-2 text-[11px] sm:gap-x-4 sm:gap-y-1.5 sm:px-3.5 sm:py-2.5 sm:text-[12.5px] font-semibold text-(--xray-text)"
        :aria-label="t('xray.legend.label')"
        @pointerdown.stop
        @wheel.stop
      >
        <li
          v-for="item in legend"
          :key="item.mark"
          class="flex items-center gap-2"
        >
          <span class="xray-square" :data-mark="item.mark" aria-hidden="true" />
          {{ item.label }}
          <span
            v-if="item.text"
            class="font-normal text-(--xray-dimmed) max-sm:hidden"
          >
            {{ item.text }}
          </span>
        </li>
      </ul>
    </slot>
  </div>
</template>
