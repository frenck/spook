<script setup lang="ts">
/**
 * The picture of one room through the Energy lens: its card with what it
 * uses, and its devices in groups by how they count. Parts of a meter in
 * another room get a group of their own, its name a way to that room.
 * Dragged, zoomed and fitted by hand, like the room under Rooms.
 *
 * On top of it, where it does not move along: where you are, the lenses,
 * Now, Today or Always on, zoom, and the legend.
 *
 * Always on draws the same room: its number, its devices and its legend
 * come through the slots `value`, `tile` and `legend`.
 */
import { computed, onBeforeUnmount, onMounted, ref, useTemplateRef } from "vue";
import { useRoute } from "vue-router";
import { areaIcon } from "../../area-icons";
import { usePanZoom } from "../../composables/pan-zoom";
import { lineOf, useHeadGrows } from "../../composables/xray-head";
import { useStrings } from "../../composables/strings";
import { keptQuery } from "../../composables/xray-lens";
import { useHass } from "../../hass";
import type { RoomLayout } from "../../xray-area";
import type { EnergyShows } from "../../xray-energy-home";
import type {
  EnergyDevice,
  EnergyGroupKey,
  EnergyRoomReading,
} from "../../xray-energy-room";
import { groupName, type AreaName } from "../../xray-energy-room-words";
import { amountOf, shareSentence } from "../../xray-energy-words";
import XrayEnergyRoomTile from "./XrayEnergyRoomTile.vue";
import XrayEnergyWhen from "./XrayEnergyWhen.vue";
import XrayLenses from "./XrayLenses.vue";
import XrayRoomWhere, { type XrayRoomFloor } from "./XrayRoomWhere.vue";
import XrayIcon from "./XrayIcon.vue";

const props = defineProps<{
  reading: EnergyRoomReading;
  layout: RoomLayout<EnergyGroupKey>;
  area: { id: string; name: string; icon: string | null };
  floor: XrayRoomFloor | undefined;
  areaName: AreaName;
  /** What the lens shows, when it is not what the reading is of. */
  shows?: EnergyShows;
}>();
const t = useStrings();
const route = useRoute();
const hass = useHass();

const language = computed(() => hass.value.language || "en");
const when = computed(() => props.reading.when);

const box = useTemplateRef<HTMLElement>("box");
// Under where you are, the lenses and Now or Today: every room starts at
// the same place, however tall it is. As tall as the bar is drawn: a long
// name wraps it to another row.
const bar = useTemplateRef<HTMLElement>("bar");
const barHeight = ref(100);
// The bar's own distance from the top; the picture has room of its own
// above the card already.
const BAR_TOP = 16;

let barObserver: ResizeObserver | undefined;
onMounted(() => {
  if (bar.value && typeof ResizeObserver !== "undefined") {
    barObserver = new ResizeObserver(() => {
      barHeight.value = bar.value?.offsetHeight || barHeight.value;
    });
    barObserver.observe(bar.value);
  }
});
onBeforeUnmount(() => barObserver?.disconnect());

const underTheBar = computed(() => BAR_TOP + barHeight.value);

// The header is one row when it fits: the name, then the number and the
// share. A long name wraps, the number and the share wrap under it, the
// share wraps in itself. The layout keeps room for one row, so whatever the
// header takes beyond that pushes the groups down, and the room grows along.
const head = useTemplateRef<HTMLElement>("head");
const name = useTemplateRef<HTMLElement>("name");
// One row is as tall as a line of the name, or the number. Read from the
// head, not a template ref: Always on puts its own number in the `value`
// slot, and a ref in a slot a parent fills stays null.
const headGrows = useHeadGrows(head, () =>
  Math.max(
    lineOf(name.value),
    head.value?.querySelector<HTMLElement>("[data-xray-energy-room-number]")
      ?.offsetHeight ?? 0,
  ),
);

const room = computed(() => ({
  ...props.layout.room,
  height: props.layout.room.height + headGrows.value,
}));

// The room, not the space Rooms keeps for an open device's entities: no
// device opens here.
const size = computed(() => ({
  width: room.value.x + room.value.width + 24,
  height: room.value.y + room.value.height + 24,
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
} = usePanZoom(box, size, { top: underTheBar });

const deviceOf = computed(
  () =>
    new Map<string, EnergyDevice>(
      props.reading.devices.map((device) => [device.tile.id, device]),
    ),
);

const amount = computed(() =>
  props.reading.room.counted && props.reading.room.value !== null
    ? amountOf(props.reading.room.value, when.value, language.value)
    : undefined,
);
const share = computed(() => shareSentence(props.reading.room, when.value, t));

const GROUP_ICONS: Record<string, string> = {
  counted: "i-mdi-lightning-bolt",
  part_of: "i-mdi-meter-electric-outline",
  sources: "i-mdi-transmission-tower",
  not_counted: "i-mdi-power-plug-outline",
  nothing: "i-mdi-minus-circle-outline",
};

const groupIcon = (key: EnergyGroupKey) =>
  GROUP_ICONS[key.startsWith("part_of:") ? "part_of" : key] ??
  "i-mdi-lightning-bolt";

/** A group of parts leads to the room of its meter, the lens kept. */
const groupLink = (key: EnergyGroupKey) => {
  const group = props.reading.groups.find((each) => each.key === key);
  const area = group?.partOf?.area;
  return area
    ? {
        path: `/xray/area/${encodeURIComponent(area)}`,
        query: keptQuery(route.query),
      }
    : undefined;
};

const groupOf = (key: EnergyGroupKey) =>
  props.reading.groups.find((each) => each.key === key)!;

// Only what is on the picture: a legend of marks nobody sees explains
// nothing.
const legend = computed(() => {
  const roles = new Set(props.reading.devices.map((device) => device.role));
  const items: { mark: string; label: string; text?: string }[] = [];
  if (roles.has("counted")) {
    items.push({
      mark: "counted",
      label: t("xray.energy.room.legend.counted"),
      text: t("xray.energy.room.legend.counted_text"),
    });
  }
  if (roles.has("not_counted")) {
    items.push({
      mark: "not_counted",
      label: t("xray.energy.room.legend.not_counted"),
      text: t("xray.energy.room.legend.not_counted_text"),
    });
  }
  if (props.reading.devices.some((device) => device.missing)) {
    items.push({
      mark: "missing",
      label: t(`xray.energy.room.legend.missing_${when.value}`),
    });
  }
  if (roles.has("nothing")) {
    items.push({
      mark: "nothing",
      label: t("xray.energy.room.legend.nothing"),
    });
  }
  return items;
});

const place = (box: {
  x: number;
  y: number;
  width: number;
  height: number;
}) => ({
  left: `${box.x}px`,
  top: `${box.y}px`,
  width: `${box.width}px`,
  height: `${box.height}px`,
});
</script>

<template>
  <div
    ref="box"
    class="xray-canvas relative min-h-90 overflow-hidden select-none"
    tabindex="0"
    role="group"
    :aria-label="t('xray.room.label', { area: area.name })"
    data-xray-energy-room-picture
    v-on="handlers"
    @click.capture="onClickCapture"
  >
    <div
      class="xray-world absolute top-0 left-0"
      :class="{ gliding }"
      :style="{
        width: `${size.width}px`,
        height: `${size.height}px`,
        transform,
      }"
      data-xray-world
    >
      <div class="xray-room absolute" :style="place(room)" data-xray-room>
        <!-- One row when it fits. Nothing here is cut off: the name wraps,
             the floor and the count go under it when they do not fit
             beside, and so do the number and the share. The share wraps,
             the number never breaks. -->
        <div
          ref="head"
          class="absolute top-3 right-5 left-5 flex flex-wrap items-baseline gap-x-4 gap-y-1 text-(--xray-highlighted)"
          data-xray-energy-room-head
        >
          <p
            class="flex min-w-0 grow flex-wrap items-center gap-x-2 gap-y-0.5 text-[15px] font-semibold"
          >
            <span class="flex min-w-0 items-center gap-2">
              <XrayIcon
                :name="areaIcon(area.icon)"
                class="size-4.5 shrink-0 text-(--xray-muted)"
              />
              <span ref="name" class="min-w-0 break-words">{{
                area.name
              }}</span>
            </span>
            <small
              class="min-w-0 text-[12px] font-medium break-words text-(--xray-dimmed)"
            >
              {{
                [floor?.name, t("xray.room.devices", { count: reading.count })]
                  .filter(Boolean)
                  .join(" · ")
              }}
            </small>
          </p>
          <slot name="value">
            <p
              v-if="amount"
              class="flex max-w-full min-w-0 items-baseline gap-2"
              data-xray-energy-room-value
            >
              <span
                class="xray-energy-amount shrink-0 text-[22px]!"
                data-xray-energy-room-number
              >
                <small v-if="reading.room.atLeast" class="xray-energy-at-least">
                  {{ t("xray.energy.at_least") }}
                </small>
                {{ amount.number }}<small>{{ amount.unit }}</small>
              </span>
              <span
                v-if="share"
                class="min-w-0 text-[12px] break-words text-(--xray-dimmed)"
              >
                {{ share }}
              </span>
            </p>
          </slot>
        </div>
      </div>

      <div
        class="absolute inset-0"
        :style="{ transform: `translateY(${headGrows}px)` }"
      >
        <section
          v-for="placed in layout.groups"
          :key="placed.group.key"
          class="xray-group absolute"
          :style="place(placed)"
          :aria-label="
            t('xray.energy.room.group_label', {
              group: groupName(groupOf(placed.group.key), areaName, t),
              count: placed.group.devices.length,
            })
          "
          :data-xray-group="placed.group.key"
        >
          <RouterLink
            v-if="groupLink(placed.group.key)"
            :to="groupLink(placed.group.key)!"
            class="xray-group-name"
            draggable="false"
            data-xray-energy-part-of
          >
            <UIcon :name="groupIcon(placed.group.key)" class="size-3.5" />
            {{ groupName(groupOf(placed.group.key), areaName, t) }}
          </RouterLink>
          <span v-else class="xray-group-name" aria-hidden="true">
            <UIcon :name="groupIcon(placed.group.key)" class="size-3.5" />
            {{ groupName(groupOf(placed.group.key), areaName, t) }}
            · {{ placed.group.devices.length }}
          </span>
        </section>

        <template v-for="placed in layout.groups" :key="placed.group.key">
          <template v-for="tile in placed.tiles" :key="tile.device.id">
            <slot
              name="tile"
              :tile="tile"
              :device="deviceOf.get(tile.device.id)!"
            >
              <XrayEnergyRoomTile
                :tile="tile"
                :device="deviceOf.get(tile.device.id)!"
                :when="reading.when"
                :area-name="areaName"
              />
            </slot>
          </template>
        </template>
      </div>
    </div>

    <!-- What floats on the picture: it does not move along. -->
    <div
      ref="bar"
      class="pointer-events-none absolute top-4 right-4 left-4 flex flex-col items-start gap-3"
    >
      <div class="flex max-w-full flex-wrap items-start gap-3">
        <XrayRoomWhere
          :area="area"
          :floor="floor"
          lens="energy"
          class="xray-float pointer-events-auto min-w-0"
          @pointerdown.stop
          @wheel.stop
        />
        <XrayLenses
          lens="energy"
          room
          class="xray-float pointer-events-auto"
          @pointerdown.stop
          @wheel.stop
        />
      </div>
      <XrayEnergyWhen
        :when="shows ?? reading.when"
        class="xray-float pointer-events-auto"
        @pointerdown.stop
        @wheel.stop
      />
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
        v-if="legend.length > 0"
        class="xray-float absolute bottom-4 left-4 flex max-w-[calc(100%-6rem)] flex-wrap items-center gap-x-4 gap-y-1.5 px-3.5 py-2.5 text-[12.5px] font-semibold text-(--xray-text)"
        :aria-label="t('xray.legend.label')"
        @pointerdown.stop
        @wheel.stop
      >
        <li
          v-for="item in legend"
          :key="item.mark"
          class="flex items-center gap-2"
          :data-legend="item.mark"
        >
          <span
            class="xray-legend-box"
            :data-mark="item.mark"
            aria-hidden="true"
          />
          {{ item.label }}
          <span v-if="item.text" class="font-normal text-(--xray-dimmed)">
            {{ item.text }}
          </span>
        </li>
      </ul>
    </slot>
  </div>
</template>
