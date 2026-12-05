<script setup lang="ts">
/**
 * The picture of one room through the Energy lens: its card with what it
 * uses, and its devices in groups by how they count. Parts of a meter in
 * another room get a group of their own, its name a way to that room.
 * Dragged, zoomed and fitted by hand, like the room under Rooms.
 *
 * On top of it, where it does not move along: where you are, the lenses,
 * Now or Today, zoom, and the legend.
 */
import { computed, onBeforeUnmount, onMounted, ref, useTemplateRef } from "vue";
import { useRoute } from "vue-router";
import { areaIcon } from "../../area-icons";
import { usePanZoom } from "../../composables/pan-zoom";
import { useStrings } from "../../composables/strings";
import { keptQuery } from "../../composables/xray-lens";
import { useHass } from "../../hass";
import type { RoomLayout } from "../../xray-area";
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
import XrayRoomWhere from "./XrayRoomWhere.vue";

const props = defineProps<{
  reading: EnergyRoomReading;
  layout: RoomLayout<EnergyGroupKey>;
  area: { id: string; name: string; icon: string | null };
  floor: string | undefined;
  areaName: AreaName;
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

// The room, not the space Rooms keeps for an open device's entities: no
// device opens here.
const size = computed(() => ({
  width: props.layout.room.x + props.layout.room.width + 24,
  height: props.layout.room.y + props.layout.room.height + 24,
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
      <div
        class="xray-room absolute"
        :style="place(layout.room)"
        data-xray-room
      >
        <p
          class="absolute top-3.5 left-5 flex items-center gap-2 text-[15px] font-semibold text-(--xray-highlighted)"
        >
          <UIcon
            :name="areaIcon(area.icon)"
            class="size-4.5 text-(--xray-muted)"
          />
          {{ area.name }}
          <small class="text-[12px] font-medium text-(--xray-dimmed)">
            {{
              [floor, t("xray.room.devices", { count: reading.count })]
                .filter(Boolean)
                .join(" · ")
            }}
          </small>
        </p>
        <p
          v-if="amount"
          class="absolute top-2.5 right-5 flex items-baseline gap-2"
          data-xray-energy-room-value
        >
          <span class="xray-energy-amount text-[22px]!">
            <small v-if="reading.room.atLeast" class="xray-energy-at-least">
              {{ t("xray.energy.at_least") }}
            </small>
            {{ amount.number }}<small>{{ amount.unit }}</small>
          </span>
          <span v-if="share" class="text-[12px] text-(--xray-dimmed)">
            {{ share }}
          </span>
        </p>
      </div>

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
        <XrayEnergyRoomTile
          v-for="tile in placed.tiles"
          :key="tile.device.id"
          :tile="tile"
          :device="deviceOf.get(tile.device.id)!"
          :when="reading.when"
          :area-name="areaName"
        />
      </template>
    </div>

    <!-- What floats on the picture: it does not move along. -->
    <div
      ref="bar"
      class="pointer-events-none absolute top-4 right-4 left-4 flex flex-col items-start gap-3"
    >
      <div class="flex flex-wrap items-start gap-3">
        <XrayRoomWhere
          :area="area"
          :floor="floor"
          class="xray-float pointer-events-auto"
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
        :when="reading.when"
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
  </div>
</template>
