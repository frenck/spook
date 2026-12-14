<script setup lang="ts">
/**
 * The picture of one room: its card, the groups of devices in it, the doors
 * to other rooms, and with a device open, its entities and its way out.
 * Dragged, zoomed and fitted by hand, like the whole home.
 *
 * On top of it, where it does not move along: where you are, the lenses
 * with a page for one room, zoom, and the legend.
 */
import {
  computed,
  onBeforeUnmount,
  nextTick,
  onMounted,
  ref,
  useTemplateRef,
  watch,
  type ComponentPublicInstance,
  type ShallowRef,
} from "vue";
import { areaIcon } from "../../area-icons";
import { useHass } from "../../hass";
import {
  endsAbove,
  FIT_MARGIN,
  fitView,
  fitWidth,
  usePanZoom,
  type Size,
} from "../../composables/pan-zoom";
import { lineOf, useHeadGrows } from "../../composables/xray-head";
import { useStrings } from "../../composables/strings";
import type { XrayLens } from "../../composables/xray-lens";
import type { Mark } from "../../xray";
import {
  pastTheEdge,
  type Door,
  type DrawnChips,
  type PlacedChips,
  type Room,
  type RoomLayout,
} from "../../xray-area";
import { entityIconOf, GROUP_ICONS } from "../../xray-area-icons";
import type { RoomNames } from "../../xray-area-words";
import type { UsesHome } from "../../xray-uses";
import XrayDeviceTile from "./XrayDeviceTile.vue";
import XrayDoor from "./XrayDoor.vue";
import XrayLenses from "./XrayLenses.vue";
import XrayPictureFrame from "./XrayPictureFrame.vue";
import XrayRoomWhere, { type XrayRoomFloor } from "./XrayRoomWhere.vue";
import XrayIcon from "./XrayIcon.vue";

const props = defineProps<{
  room: Room;
  layout: RoomLayout;
  names: RoomNames;
  area: { id: string; name: string; icon: string | null };
  floor: XrayRoomFloor | undefined;
  /** What each door says, in the order of the room's doors. */
  doorWords: string[];
  /** Which way each door goes, in the same order. */
  doorArrows: ("up" | "down" | "along")[];
  /** The icon of each door's room, in the same order. */
  doorIcons: string[];
  openId: string | undefined;
  /** The lens it is seen through: Rooms, unless a lens draws on it. */
  lens?: XrayLens;
  /**
   * The devices the lens looks at, by ID. The others step back. Without,
   * every device is drawn the same.
   */
  look?: ReadonlySet<string>;
  /** Through the What uses it lens: what uses each device, for its mark. */
  uses?: UsesHome;
  /**
   * Through a lens with words for the open device: they go over its chips,
   * with a way to the side that says it in full. Null while they are still
   * read, undefined for a lens without. The layout keeps room for them, see
   * `lead`.
   */
  openSays?: string | null;
}>();
const emit = defineEmits<{
  select: [id: string];
  /** The way to the side, from the open device's words. */
  side: [];
  /** How tall the open device's words are, with the head over them. */
  lead: [height: number];
  /** How tall these chips are, without the head over them. */
  chips: [of: keyof DrawnChips, height: number | undefined];
}>();
const t = useStrings();

/** Says how tall an element is drawn: once it is there, and on a change. */
const whenDrawn = (
  drawn: Readonly<ShallowRef<HTMLElement | null>>,
  say: (height: number) => void,
) => {
  let observer: ResizeObserver | undefined;
  watch(
    drawn,
    (element) => {
      observer?.disconnect();
      if (!element || typeof ResizeObserver === "undefined") {
        return;
      }
      observer = new ResizeObserver(() => say(element.offsetHeight));
      observer.observe(element);
    },
    { flush: "post", immediate: true },
  );
  onBeforeUnmount(() => observer?.disconnect());
};

// The words over the open device's chips are measured, so the layout
// gives them exactly their room, whatever they wrap to. So are the chips:
// each says its state too, and wraps to another line when that changes.
whenDrawn(useTemplateRef<HTMLElement>("openLead"), (height) =>
  emit("lead", height),
);
whenDrawn(useTemplateRef<HTMLElement>("looseChips"), (height) =>
  emit("chips", "loose", height || undefined),
);
whenDrawn(useTemplateRef<HTMLElement>("openChips"), (height) =>
  emit("chips", "open", height || undefined),
);

/** The mark of a device and how many places use it, through What uses it. */
const useOf = (id: string) => {
  const mark = props.uses?.marks.get(id);
  return mark === undefined
    ? undefined
    : {
        mark,
        places: props.uses!.things.get(id)?.places ?? 0,
        behind: props.uses!.things.get(id)?.behind ?? 0,
      };
};
const hass = useHass();

// The room's name wraps when it is long. The layout keeps room for one
// row, so whatever the header takes beyond that pushes everything under it
// down: the groups, the doors and the lines between them. The room and the
// picture grow along.
const head = useTemplateRef<HTMLElement>("head");
const name = useTemplateRef<HTMLElement>("name");
const headGrows = useHeadGrows(head, () => lineOf(name.value));

const roomBox = computed(() => ({
  ...props.layout.room,
  height: props.layout.room.height + headGrows.value,
}));

const box = useTemplateRef<HTMLElement>("box");
// Under where you are and the lenses: the room starts there, however tall
// the bar is drawn. A long name wraps it to another row.
const bar = useTemplateRef<HTMLElement>("bar");
// Until measured, one row: as tall as where you are, `min-h-11`.
const barHeight = ref(44);
// The bar's own distance from the top; the picture has room of its own
// above the card already.
const BAR_TOP = 16;

// How wide the box is: what is past its right edge gets a word.
const boxWidth = ref(0);

// The frame: the legend, More to the right and the zoom. From lg it floats
// over the bottom of the picture, but only over a room that ends above it
// at rest. Over a room that runs on under it, it would cover the room's
// end, so it takes a row of its own under the picture, as under lg.
const root = useTemplateRef<HTMLElement>("root");
const frame = useTemplateRef<ComponentPublicInstance>("frame");
// How tall the picture is with the frame floating: the whole of it.
const rootHeight = ref(0);
// How tall the frame is while it floats at rest, kept while it has its own
// row. Panned, More to the right can come up in it: that is not the room's.
const floatingHeight = ref(0);
// The frame's own distance from the bottom, `lg:bottom-4`.
const FRAME_BOTTOM = 16;

let barObserver: ResizeObserver | undefined;
let boxObserver: ResizeObserver | undefined;
let rootObserver: ResizeObserver | undefined;
let frameObserver: ResizeObserver | undefined;
// The width changed while the picture was panned: measure the frame again
// once it is back at rest.
let measureAtRest = false;

/** How tall the frame is while it floats at rest; never while panned. */
const readFloating = () => {
  const frameElement = frame.value?.$el as HTMLElement | undefined;
  if (
    frameElement &&
    !moved.value &&
    getComputedStyle(frameElement).position === "absolute"
  ) {
    floatingHeight.value = frameElement.offsetHeight;
  }
};

/**
 * Lets the frame float once more and measures it right after it is drawn
 * so. Not left to the frame's observer: a frame that floated already and
 * keeps its size gets no word from it.
 */
const measureFloating = async () => {
  floatingHeight.value = 0;
  await nextTick();
  readFloating();
};
onMounted(() => {
  if (typeof ResizeObserver === "undefined") {
    return;
  }
  if (bar.value) {
    barObserver = new ResizeObserver(() => {
      barHeight.value = bar.value?.offsetHeight || barHeight.value;
    });
    barObserver.observe(bar.value);
  }
  if (box.value) {
    boxObserver = new ResizeObserver(() => {
      const width = box.value?.clientWidth ?? 0;

      // At another width the legend wraps differently: how tall the frame
      // floated before says nothing now, and a frame with a row of its own
      // is never measured floating. At rest, it floats once more to be
      // measured again. Panned, the frame stays put until it is back.
      if (width !== boxWidth.value) {
        if (moved.value) {
          measureAtRest = true;
        } else {
          void measureFloating();
        }
      }
      boxWidth.value = width;
    });
    boxObserver.observe(box.value);
  }
  if (root.value) {
    rootObserver = new ResizeObserver(() => {
      rootHeight.value = root.value?.clientHeight ?? 0;
    });
    rootObserver.observe(root.value);
  }
  const frameElement = frame.value?.$el as HTMLElement | undefined;
  if (frameElement) {
    frameObserver = new ResizeObserver(readFloating);
    frameObserver.observe(frameElement);
  }
});
onBeforeUnmount(() => {
  barObserver?.disconnect();
  boxObserver?.disconnect();
  rootObserver?.disconnect();
  frameObserver?.disconnect();
});

const underTheBar = computed(() => BAR_TOP + barHeight.value);

/**
 * The smallest text in the room is 12 pixels: at rest it never shows
 * smaller. A room that fits the box at that size shows whole, one that
 * does not opens on its start, from the top, and pans to the rest.
 */
const SMALLEST_SCALE = 1;
const restingView = (picture: Size, box: Size) => {
  const whole = fitView(picture, box, underTheBar.value);
  return whole.scale >= SMALLEST_SCALE
    ? whole
    : fitWidth({
        top: underTheBar.value,
        smallest: SMALLEST_SCALE,
        largest: SMALLEST_SCALE,
      })(picture, box);
};

const size = computed(() => ({
  width: props.layout.width,
  height: props.layout.height + headGrows.value,
}));
const {
  view,
  transform,
  gliding,
  zoomIn,
  zoomOut,
  fit,
  panBy,
  canZoomIn,
  canZoomOut,
  moved,
  handlers,
  onClickCapture,
} = usePanZoom(box, size, { top: underTheBar, fit: restingView });

watch(moved, (now) => {
  if (!now && measureAtRest) {
    measureAtRest = false;
    void measureFloating();
  }
});

// Another room, or the room changed live: what the frame holds at rest
// can change with it, like More that goes with the last door past the
// edge. A frame with a row of its own is never measured floating, so it
// floats once more to be measured. Never on the frame's own docking: that
// leaves the layout as it is.
watch(
  () => props.layout,
  () => {
    if (moved.value) {
      measureAtRest = true;
    } else {
      void measureFloating();
    }
  },
);

/**
 * Whether the frame floats: judged on the room at rest, in the picture as
 * tall as it is with the frame floating. Never on where a person panned or
 * zoomed it, so the frame stays put while they do. Judged again when the
 * picture changes size, or the room does: a device opened or closed, or
 * another room. Until measured, it floats, the way it always did.
 */
const frameFloats = computed(() => {
  if (rootHeight.value === 0 || floatingHeight.value === 0) {
    return true;
  }
  const tall = { width: boxWidth.value, height: rootHeight.value };
  // The card is what the frame may not cover: below it the picture only
  // keeps room.
  const card = {
    width: size.value.width,
    height: roomBox.value.y + roomBox.value.height,
  };
  return endsAbove(
    restingView(size.value, tall),
    card,
    tall,
    floatingHeight.value + FRAME_BOTTOM,
  );
});

/** What the zoom under the picture works on. */
const zoomable = computed(() => ({
  zoomIn,
  zoomOut,
  fit,
  canZoomIn: canZoomIn.value,
  canZoomOut: canZoomOut.value,
}));

/** What More to the right leads to: see `pastTheEdge`. */
const right = computed(() =>
  pastTheEdge(props.layout, view.value, boxWidth.value),
);

/** Moves the room left just far enough to show the next one whole. */
const showRight = () => {
  const next = right.value[0];
  if (next === undefined) {
    return;
  }
  const { x, scale } = view.value;
  const toItsEnd = x + next.end * scale - (boxWidth.value - FIT_MARGIN);
  const toItsStart = x + next.start * scale - FIT_MARGIN;
  // A device wider than the box shows its start first, its end next time.
  panBy(-(toItsStart > 0.5 ? Math.min(toItsEnd, toItsStart) : toItsEnd), 0);
};

const openTile = computed(() =>
  props.openId === undefined ? undefined : props.layout.tiles.get(props.openId),
);

/** The doors the open device goes through. */
const lit = (door: Door) => {
  const tile = openTile.value?.device;
  if (!tile) {
    return false;
  }
  const ids = new Set([tile.id, ...tile.twins.map((twin) => twin.id)]);
  return door.inside.some((id) => ids.has(id));
};

/**
 * What an entity says right now, the way Home Assistant shows it: its name,
 * and its state translated, with its unit. Nothing when it has no state,
 * like when its integration did not load.
 *
 * An entity of the open device goes by its own name: the device is named
 * over the chips. One here without its device keeps its whole name, its
 * device is not on the picture to say it.
 */
const chip = (entityId: string, fallback: string, own: boolean) => {
  const state = hass.value.states[entityId];
  if (!state) {
    return { name: fallback, value: undefined };
  }
  return {
    name: own
      ? hass.value.formatEntityName(state, { type: "entity" }) || fallback
      : fallback,
    value: hass.value.formatEntityState(state),
  };
};

const chipsOf = (placed: PlacedChips, own: boolean) =>
  placed.entities.map((entity) => ({
    id: entity.entity_id,
    icon: entityIconOf(entity),
    ...chip(entity.entity_id, entity.name, own),
  }));

const legend = computed(
  (): { mark: Mark | "link"; label: string; text?: string }[] => [
    { mark: "device", label: t("xray.legend.device") },
    { mark: "hub", label: t("xray.legend.hub") },
    { mark: "unreachable", label: t("xray.legend.unreachable") },
    { mark: "low", label: t("xray.legend.low") },
    { mark: "off", label: t("xray.legend.off") },
    {
      mark: "link",
      label: t("xray.room.legend.link"),
      text: t("xray.room.legend.link_text"),
    },
  ],
);

const LEGEND_ICONS: Partial<Record<Mark | "link", string>> = {
  unreachable: "i-mdi-lan-disconnect",
  low: "i-mdi-battery-alert-variant-outline",
  link: "i-mdi-arrow-right",
};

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
  <!--
    The picture, and under it its frame: the legend, More to the right and
    the zoom. From lg they float over the picture's corners. Under it they
    get a row of their own: on a narrow screen a room is taller than the
    picture at 12 pixels, and the frame would lie on its cards. Outside the
    canvas, the frame passes the keyboard on itself: after Zoom in, the
    arrows still move the room, and a drag let go over it ends. Floating, it keeps one row: the legend
    wraps its own items, so the controls never climb over the cards. A room
    that runs on under it at rest gets the frame in a row of its own on a
    desktop too: see `frameFloats`.
  -->
  <div ref="root" class="relative flex flex-col">
    <div
      ref="box"
      class="xray-canvas relative min-h-90 flex-1 overflow-hidden select-none"
      tabindex="0"
      role="group"
      :aria-label="t('xray.room.label', { area: area.name })"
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
        <div class="xray-room absolute" :style="place(roomBox)" data-xray-room>
          <!-- Nothing here is cut off: the name wraps, and the floor and the
             count go under it when they do not fit beside. -->
          <p
            ref="head"
            class="absolute top-3.5 right-5 left-5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[15px] font-semibold text-(--xray-highlighted)"
            data-xray-room-head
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
                [floor?.name, t("xray.room.devices", { count: room.count })]
                  .filter(Boolean)
                  .join(" · ")
              }}
            </small>
          </p>
        </div>

        <div
          class="absolute inset-0"
          :style="{ transform: `translateY(${headGrows}px)` }"
        >
          <svg
            class="pointer-events-none absolute inset-0"
            :width="layout.width"
            :height="layout.height"
            aria-hidden="true"
          >
            <path
              v-for="(line, index) in layout.lines"
              :key="index"
              class="xray-link"
              :data-kind="line.kind"
              :d="line.d"
            />
          </svg>

          <section
            v-for="placed in layout.groups"
            :key="placed.group.key"
            class="xray-group absolute"
            :style="place(placed)"
            :aria-label="
              t('xray.room.group_label', {
                group: t(`xray.room.groups.${placed.group.key}`),
                count: placed.group.devices.length,
              })
            "
            :data-xray-group="placed.group.key"
          >
            <span class="xray-group-name" aria-hidden="true">
              <UIcon :name="GROUP_ICONS[placed.group.key]" class="size-3.5" />
              {{ t(`xray.room.groups.${placed.group.key}`) }}
              · {{ placed.group.devices.length }}
            </span>
          </section>

          <XrayDeviceTile
            v-for="tile in layout.groups.flatMap((placed) => placed.tiles)"
            :key="tile.device.id"
            :tile="tile"
            :open="tile.device.id === openTile?.device.id"
            :faded="look !== undefined && !look.has(tile.device.id)"
            :use="useOf(tile.device.id)"
            @select="emit('select', tile.device.id)"
          />

          <section
            v-if="layout.loose"
            class="xray-group absolute pt-7.5"
            :style="place(layout.loose)"
            :aria-label="t('xray.room.loose.label')"
            data-xray-loose-entities
          >
            <span class="xray-group-name" aria-hidden="true">
              <UIcon name="i-mdi-shape-outline" class="size-3.5" />
              {{ t("xray.room.loose.title") }} ·
              {{ layout.loose.entities.length }}
            </span>
            <ul ref="looseChips" class="flex flex-wrap gap-2 px-3">
              <li
                v-for="entity in chipsOf(layout.loose, false)"
                :key="entity.id"
                class="xray-chip"
              >
                <UIcon
                  :name="entity.icon"
                  class="size-3.5 shrink-0 text-(--xray-muted)"
                />
                <span>{{ entity.name }}</span>
                <b v-if="entity.value">{{ ` ${entity.value}` }}</b>
              </li>
            </ul>
          </section>

          <section
            v-if="layout.open && openTile"
            class="xray-group absolute"
            :class="openSays === undefined ? 'pt-7.5' : undefined"
            data-kind="open"
            :style="place(layout.open)"
            :aria-label="
              t('xray.room.open.label', { device: openTile.device.name })
            "
            data-xray-open
          >
            <span class="xray-group-name" aria-hidden="true">
              {{ t("xray.room.open.title", { device: openTile.device.name }) }}
            </span>
            <!-- Under the side when the picture is narrow: so the answer is
               here too, the same words, and a way to the rest of them. -->
            <div
              v-if="openSays !== undefined"
              ref="openLead"
              class="px-3 pt-7.5 pb-2"
              data-xray-open-lead
            >
              <p
                class="min-h-[1lh] max-w-70 text-[13px] leading-snug text-default"
                data-xray-open-says
              >
                {{ openSays ?? "" }}
              </p>
              <button
                type="button"
                class="mt-1 text-[13px] font-semibold text-primary underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-primary"
                data-xray-open-side
                @pointerdown.stop
                @click="emit('side')"
              >
                {{ t("xray.uses.room.device.side") }}
              </button>
            </div>
            <ul
              v-if="layout.open.entities.length > 0"
              ref="openChips"
              class="flex flex-wrap gap-2 px-3"
            >
              <li
                v-for="entity in chipsOf(layout.open, true)"
                :key="entity.id"
                class="xray-chip"
                data-xray-entity
              >
                <UIcon
                  :name="entity.icon"
                  class="size-3.5 shrink-0 text-(--xray-muted)"
                />
                <span>{{ entity.name }}</span>
                <b v-if="entity.value">{{ ` ${entity.value}` }}</b>
              </li>
            </ul>
          </section>

          <XrayDoor
            v-for="(placed, index) in layout.doors"
            :key="placed.door.area ?? ''"
            :door="placed"
            :name="names.area(placed.door.area)"
            :floor="names.floorOf(placed.door.area)"
            :icon="doorIcons[index] ?? 'i-mdi-help-circle-outline'"
            :words="doorWords[index] ?? ''"
            :arrow="doorArrows[index] ?? 'along'"
            :lit="lit(placed.door)"
          />
        </div>
      </div>

      <!-- What floats on the picture: it does not move along. -->
      <div
        ref="bar"
        class="pointer-events-none absolute top-4 right-4 left-4 flex flex-wrap items-start gap-3"
        data-xray-room-bar
      >
        <XrayRoomWhere
          :area="area"
          :floor="floor"
          :lens="lens ?? 'rooms'"
          class="xray-float pointer-events-auto"
          @pointerdown.stop
          @wheel.stop
        />
        <XrayLenses
          :lens="lens ?? 'rooms'"
          room
          class="xray-float pointer-events-auto"
          @pointerdown.stop
          @wheel.stop
        />
        <!-- A row of its own, like the repair a page was opened from: the
           picture starts under it, it is measured with the bar. -->
        <div v-if="$slots.bar" class="flex basis-full">
          <slot name="bar" />
        </div>
      </div>
    </div>

    <XrayPictureFrame
      ref="frame"
      class="xray-room-frame pointer-events-none flex flex-wrap items-end justify-between gap-2"
      :class="
        frameFloats
          ? 'max-lg:bg-(--xray-canvas) max-lg:px-3 max-lg:pt-2 max-lg:pb-3 lg:absolute lg:right-4 lg:bottom-4 lg:left-4 lg:flex-nowrap'
          : 'bg-(--xray-canvas) px-3 pt-2 pb-3'
      "
      data-xray-room-frame
      :data-floats="frameFloats || undefined"
      :picture="zoomable"
      :handlers="handlers"
      :controls="
        frameFloats
          ? 'pointer-events-auto ms-auto flex items-center gap-2 lg:shrink-0 lg:flex-col lg:items-end'
          : 'pointer-events-auto ms-auto flex items-center gap-2'
      "
      :zoom="frameFloats ? 'lg:flex-col' : undefined"
    >
      <!-- A lens with marks of its own brings its own legend. -->
      <slot name="legend">
        <ul
          class="xray-float pointer-events-auto flex max-w-full flex-wrap items-center gap-x-2.5 gap-y-1 px-2.5 py-2 text-xs font-semibold text-(--xray-text) sm:gap-x-4 sm:gap-y-1.5 sm:px-3.5 sm:py-2.5 sm:text-[12.5px]"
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
            <UIcon
              v-if="LEGEND_ICONS[item.mark]"
              :name="LEGEND_ICONS[item.mark]!"
              class="size-4"
              :class="{
                'text-(--xray-bad)': item.mark === 'unreachable',
                'text-(--xray-warn)': item.mark === 'low',
              }"
              aria-hidden="true"
            />
            <span
              v-else
              class="xray-legend-box"
              :data-mark="item.mark"
              aria-hidden="true"
            />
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

      <template #beside>
        <UButton
          v-if="right.length > 0"
          class="xray-float"
          icon="i-mdi-chevron-right"
          color="neutral"
          variant="ghost"
          data-xray-room-more-right
          @click="showRight"
        >
          {{ t("xray.room.more_right", { count: right.length }) }}
        </UButton>
      </template>
    </XrayPictureFrame>
  </div>
</template>
