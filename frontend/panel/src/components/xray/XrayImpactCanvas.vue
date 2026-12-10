<script setup lang="ts">
/**
 * What uses one device as a picture: the device in its room, its
 * neighbours quiet beside it, and a line to every place that uses it, the
 * places grouped by what they do with it.
 *
 * Never by colour alone: each group's line has a stroke of its own, said
 * in the legend, and each group its heading. A place reached only through
 * an area, floor or label carries that one step on its line. Nothing is
 * drawn the answer does not back: no line to a place I am not sure of.
 *
 * The lines follow where the places are drawn, measured once they are,
 * and again when the page or the column of places changes size: a name
 * that wraps differently moves every card under it.
 */
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  useTemplateRef,
  watch,
} from "vue";
import { useStrings } from "../../composables/strings";
import type { Icon } from "../../spook-icons";
import type {
  ImpactGroupKey,
  ImpactReading,
  ImpactRow,
} from "../../xray-impact";
import { GROUP_ICONS } from "../../xray-impact-words";
import XrayImpactRow from "./XrayImpactRow.vue";
import XrayIcon from "./XrayIcon.vue";

/** A thing in the room, the device itself or a neighbour. */
export interface ImpactRoomThing {
  id: string;
  name: string;
  icon: Icon;
}

const props = defineProps<{
  reading: ImpactReading;
  device: ImpactRoomThing;
  /** What the device is, under its name, like its model. */
  model?: string;
  /** Its room and floor, or No room yet. */
  room: { name: string; floor?: string; icon: string };
  neighbours: ImpactRoomThing[];
  /** How many more neighbours there are than are drawn. */
  more: number;
  entityName: (entityId: string) => string;
}>();
const t = useStrings();

const canvas = useTemplateRef<HTMLElement>("canvas");
const anchor = useTemplateRef<HTMLElement>("anchor");
const places = useTemplateRef<HTMLElement>("places");

interface Line {
  key: string;
  group: ImpactGroupKey;
  /** Why the place is not working right now, when it is not. */
  off?: string;
  path: string;
  /** Where a step through an area, floor or label sits: right of the line's end. */
  step?: { label: string; right: number; top: number };
}

const lines = ref<Line[]>([]);
const size = ref({ width: 0, height: 0 });

/** The one step a place takes to reach the device, when that is all it takes. */
const stepOf = (row: ImpactRow): string | undefined => {
  const { place } = row;
  if (place.device || place.entities.length > 0 || place.through.length === 0) {
    return undefined;
  }
  const [way] = place.through;
  return t(`xray.uses.device.way.${way!.kind}`, { name: way!.name });
};

const rowsByKey = computed(
  () =>
    new Map<string, ImpactRow>(
      props.reading.groups.flatMap((group) =>
        group.rows.map((row) => [`${row.kind}:${row.place.id}`, row] as const),
      ),
    ),
);

const measure = () => {
  const box = canvas.value?.getBoundingClientRect();
  const from = anchor.value?.getBoundingClientRect();
  if (!box || !from || !canvas.value) {
    return;
  }

  size.value = { width: box.width, height: box.height };
  const x0 = from.right - box.left;
  const y0 = from.top + from.height / 2 - box.top;

  lines.value = [
    ...canvas.value.querySelectorAll<HTMLElement>("[data-xray-impact-end]"),
  ].map((end) => {
    const to = end.getBoundingClientRect();
    const x1 = to.left - box.left;
    const y1 = to.top + to.height / 2 - box.top;
    const bend = Math.max(40, (x1 - x0) / 2);
    const key = end.dataset.xrayImpactEnd!;
    const row = rowsByKey.value.get(key)!;
    const label = stepOf(row);
    return {
      key,
      group: end.dataset.group as ImpactGroupKey,
      off: row.place.off ?? undefined,
      path: `M ${x0} ${y0} C ${x0 + bend} ${y0}, ${x1 - bend} ${y1}, ${x1} ${y1}`,
      step:
        label === undefined
          ? undefined
          : { label, right: box.width - x1 + 14, top: y1 },
    };
  });
};

let observer: ResizeObserver | undefined;
onMounted(() => {
  void nextTick(measure);
  if (typeof ResizeObserver !== "undefined" && canvas.value) {
    observer = new ResizeObserver(() => measure());
    observer.observe(canvas.value);
    if (places.value) {
      observer.observe(places.value);
    }
  }
});
onBeforeUnmount(() => observer?.disconnect());
watch(
  () => props.reading,
  () => void nextTick(measure),
);

const LEGEND: readonly ImpactGroupKey[] = [
  "starts",
  "checks",
  "does",
  "shows",
  "builds",
  "names",
];
const legend = computed(() =>
  LEGEND.filter((key) =>
    props.reading.groups.some((group) => group.key === key),
  ),
);
</script>

<template>
  <div class="flex flex-col gap-5">
    <div
      ref="canvas"
      class="xray-impact-canvas relative grid items-center gap-x-6"
      role="group"
      :aria-label="t('xray.uses.device.canvas_label', { device: device.name })"
      data-xray-impact-canvas
    >
      <svg
        class="pointer-events-none absolute inset-0 overflow-visible"
        :width="size.width"
        :height="size.height"
        aria-hidden="true"
      >
        <path
          v-for="line in lines"
          :key="line.key"
          :d="line.path"
          class="xray-impact-line"
          :data-group="line.group"
          :data-off="line.off"
        />
      </svg>

      <section
        class="xray-impact-room relative self-center"
        :aria-label="room.floor ? `${room.name}, ${room.floor}` : room.name"
      >
        <header
          class="mb-4 flex items-baseline gap-2 text-[15px] font-semibold text-(--xray-highlighted)"
        >
          <XrayIcon
            :name="room.icon"
            class="size-4.5 shrink-0 self-center text-(--xray-muted)"
          />
          <span class="truncate">{{ room.name }}</span>
          <span
            v-if="room.floor"
            class="shrink-0 text-[12.5px] font-normal text-(--xray-dimmed)"
          >
            {{ room.floor }}
          </span>
        </header>

        <div class="flex flex-col items-center gap-1.5 py-4">
          <span ref="anchor" class="xray-impact-device" data-xray-impact-device>
            <UIcon :name="device.icon" class="size-6" />
          </span>
          <span
            class="text-center text-[13.5px] font-semibold text-(--xray-highlighted)"
          >
            {{ device.name }}
          </span>
          <span
            v-if="model"
            class="text-center text-[11.5px] text-(--xray-muted)"
          >
            {{ model }}
          </span>
        </div>

        <ul
          v-if="neighbours.length > 0"
          class="mt-3 flex flex-wrap justify-center gap-x-4 gap-y-3"
          aria-hidden="true"
        >
          <li
            v-for="neighbour in neighbours"
            :key="neighbour.id"
            class="xray-impact-neighbour"
          >
            <span class="xray-impact-neighbour-icon">
              <UIcon :name="neighbour.icon" class="size-4" />
            </span>
            <span class="max-w-24 truncate">{{ neighbour.name }}</span>
          </li>
          <li v-if="more > 0" class="xray-impact-neighbour self-center">
            {{ t("xray.uses.device.room_more", { count: more }) }}
          </li>
        </ul>
      </section>

      <div ref="places" class="flex flex-col gap-5 py-2">
        <section
          v-for="group in reading.groups"
          :key="group.key"
          :aria-label="
            t('xray.uses.device.group_count', {
              group: t(`xray.uses.device.groups.${group.key}.title`),
              count: group.rows.length,
            })
          "
          :data-xray-impact-group="group.key"
        >
          <h3
            class="mb-2 flex items-center gap-2 text-xs font-bold tracking-[0.09em] text-(--xray-dimmed) uppercase"
            aria-hidden="true"
          >
            <UIcon :name="GROUP_ICONS[group.key]" class="size-3.5" />
            {{ t(`xray.uses.device.groups.${group.key}.title`) }}
            <span class="font-normal tracking-normal normal-case">
              {{ t(`xray.uses.device.groups.${group.key}.text`) }}
            </span>
          </h3>
          <ul class="flex flex-col gap-2.5">
            <li
              v-for="row in group.rows"
              :key="`${row.kind}:${row.place.id}`"
              class="xray-impact-card"
              :data-xray-impact-end="`${row.kind}:${row.place.id}`"
              :data-group="group.key"
            >
              <XrayImpactRow
                :row="row"
                :group="group.key"
                :entity-name="entityName"
              />
            </li>
          </ul>
        </section>
      </div>

      <span
        v-for="line in lines.filter((each) => each.step)"
        :key="`step:${line.key}`"
        class="xray-impact-step"
        :style="{ right: `${line.step!.right}px`, top: `${line.step!.top}px` }"
        aria-hidden="true"
      >
        {{ line.step!.label }}
      </span>
    </div>

    <div
      v-if="legend.length > 0"
      class="xray-float flex flex-wrap items-center gap-x-5 gap-y-2 self-start px-4 py-2.5 text-[12.5px] text-(--xray-text)"
      :aria-label="t('xray.uses.device.legend')"
      role="group"
      data-xray-impact-legend
    >
      <span
        v-for="key in legend"
        :key="key"
        class="flex items-center gap-2"
        :data-xray-impact-legend-group="key"
      >
        <svg width="28" height="6" aria-hidden="true">
          <path d="M 1 3 L 27 3" class="xray-impact-line" :data-group="key" />
        </svg>
        {{ t(`xray.uses.device.groups.${key}.title`) }}
      </span>
    </div>
  </div>
</template>
