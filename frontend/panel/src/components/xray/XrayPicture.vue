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
 *
 * With `readable`, it opens from the top instead of whole: never so small
 * that its smallest text is under 12 px on the screen, and every room in
 * view whole or not at all, like a hub's page. Its zoom and "More below"
 * are then the page's to put in a frame under it, see `defineExpose`:
 * nothing floats over a room at rest.
 */
import { computed, onBeforeUnmount, useTemplateRef, watch } from "vue";
import { useRoute, type RouteLocationRaw } from "vue-router";
import { useHass } from "../../hass";
import {
  FIT_MARGIN,
  fitCards,
  fitView,
  usePanZoom,
  type Size,
  type View,
} from "../../composables/pan-zoom";
import { useStrings } from "../../composables/strings";
import { keptQuery } from "../../composables/xray-lens";
import {
  AIR_UNDER,
  nextSaid,
  type Box,
  type DrawnArea,
  type DrawnFloor,
  type Home,
  type Layout,
  type Mark,
  type Rail,
} from "../../xray";
import {
  blocksBelow,
  panToNext,
  restingHeight,
  type Block,
} from "../../xray-hub";
import type { Icon } from "../../spook-icons";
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
   * No room yet as one more room of a lens, like one automation's: its own
   * share where the count goes, faded when the lens does not come there,
   * and no way to another task. Without, the home's count and its link.
   */
  cornerShare?: { text: string; faded: boolean };
  /**
   * No room yet steps back like a room where all is fine, for a lens that
   * fades those. Its foot then comes from the lens too: see the
   * `corner-foot` slot.
   */
  cornerFine?: boolean;
  /**
   * Where the name of a floor leads, for a lens that has a page per floor.
   * Without, the name is only a name.
   */
  floorTo?: (floor: DrawnFloor) => RouteLocationRaw;
  /**
   * One more line under the name of a floor, for a lens with something on
   * the floor itself, in none of its rooms. Its icon goes along.
   */
  railNote?: (floor: DrawnFloor) => { text: string; icon: Icon } | undefined;
  /**
   * How tall what each tile says is drawn, by area ID. The page lays the
   * house out again with it. A lens whose tiles say nothing leaves it out.
   */
  said?: ReadonlyMap<string, number>;
  /**
   * Opens from the top, `top` down the box under what floats there, never
   * so small that `smallestText`, in pixels, reads under 12 on the screen.
   * `room` and `width` are how much room the page has for it: the box ends
   * under and beside the last rooms whole in view, never through one.
   */
  readable?: {
    top: number;
    room: number;
    width: number;
    smallestText: number;
  };
  /**
   * What else a lens draws on the world that shows whole or not at all,
   * like the box of nodes without a device under the house: with
   * `readable`, the box is never cut through one, and More below counts it.
   */
  more?: readonly Box[];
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
/** Text never smaller than this on the screen, at rest. */
const READABLE_TEXT = 12;
/**
 * Room kept under the last whole room at the cut, and under a room More
 * below leads to: less than the gap between two rooms, so none of the next
 * one shows.
 */
const CUT_ROOM = 10;

/** The air kept over Spook on the ridge at rest, with `readable`. */
const GHOST_AIR = 8;

/** The ground line is drawn on the ground, this thick under it at most. */
const GROUND_LINE = 2;

/**
 * Where the name of a floor goes: left of its storey, in the middle, or
 * over its rooms on a narrow screen.
 */
const railAt = (rail: Rail) =>
  rail.above
    ? {
        "data-above": "",
        style: {
          left: `${rail.above.x}px`,
          top: `${rail.y}px`,
          width: `${rail.above.width}px`,
        },
      }
    : {
        class: "left-0 w-26 -translate-y-1/2 text-right",
        style: { top: `${rail.y}px` },
      };

/** The key of No room yet among the rooms. */
const CORNER = "\u0000corner";

/** A room, or No room yet, where it is in the picture. */
interface Card {
  key: string;
  x: number;
  width: number;
  top: number;
  bottom: number;
}

/** Every room and No room yet, where it is in the picture. */
const cards = computed((): Card[] =>
  [
    ...props.layout.tiles.map((tile) => ({ key: tile.area.id, box: tile })),
    ...(props.layout.corner ? [{ key: CORNER, box: props.layout.corner }] : []),
    ...(props.more ?? []).map((box, index) => ({ key: `more:${index}`, box })),
  ]
    .map(({ key, box }) => ({
      key,
      x: box.x,
      width: box.width,
      top: box.y,
      bottom: box.y + (box.height ?? 0),
    }))
    .sort((one, other) => one.x - other.x),
);

/**
 * At rest with `readable`: from the top, as large as fits the room the
 * page has, never so small the text is hard to read, never larger than
 * life. A picture wider than that starts at its start and ends at the end
 * of a room, like a room's page under Connections. By the room the page
 * has, not the box: the box is cut to whole rooms.
 */
const readableView = (picture: Size, box: Size): View => {
  const { top, room, width, smallestText } = props.readable!;
  const smallest = READABLE_TEXT / smallestText;
  const space = {
    width: width > 0 ? width : box.width,
    height: room > 0 ? room : box.height,
  };
  // The air over Spook on the ridge is nothing: it may go under what
  // floats over the top. The roof stays, as on Rooms: never under it.
  const air = Math.max(0, props.layout.ghost.y - GHOST_AIR);
  const scale = Math.min(
    1,
    Math.max(
      smallest,
      fitView(picture, { ...space, height: space.height + air }, top).scale,
    ),
  );
  if (picture.width * scale <= space.width - 2 * FIT_MARGIN) {
    const left = (space.width - picture.width * scale) / 2;
    return { scale, x: Math.max(FIT_MARGIN, left), y: top - air * scale };
  }
  const start = fitCards({ top, smallest, largest: scale })(
    picture,
    space,
    cards.value,
  );
  return { ...start, y: start.y - air * start.scale };
};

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
  handlers,
  onClickCapture,
} = usePanZoom(
  box,
  size,
  // The top goes along: when what floats over it grows, it refits.
  props.readable ? { fit: readableView, top: () => props.readable?.top } : {},
);

/** The room the page has with `readable`, and how it shows at rest. */
const atRest = computed(() => {
  const room = props.readable?.room ?? 0;
  const width = props.readable?.width ?? 0;
  if (room === 0 || width === 0) {
    return undefined;
  }
  return {
    room,
    width,
    rest: readableView(size.value, { width, height: room }),
  };
});

/**
 * Whether the picture is where it rests, across: More below moves it up
 * and down, not across. Moved across by hand, every room shows again.
 */
const restingAcross = computed(() => {
  const rest = atRest.value?.rest;
  return (
    rest !== undefined &&
    Math.abs(view.value.x - rest.x) < 0.5 &&
    Math.abs(view.value.scale - rest.scale) < 0.001
  );
});

/**
 * The rooms the right edge of a box this wide cuts in two, at this view.
 * Only one with a room beside it on its left that shows whole: the first
 * room of a floor shows even when the box is too narrow for it, names that
 * read win over a whole room, like `fitCards`.
 */
const cutInTwo = (at: View, width: number): ReadonlySet<string> => {
  const left = (card: Card) => at.x + card.x * at.scale;
  const right = (card: Card) => at.x + (card.x + card.width) * at.scale;
  const whole = cards.value.filter(
    (card) => left(card) >= 0 && right(card) <= width + 0.5,
  );
  return new Set(
    cards.value
      .filter(
        (card) =>
          right(card) > width + 0.5 &&
          whole.some(
            (other) =>
              other.x + other.width <= card.x &&
              other.top < card.bottom &&
              card.top < other.bottom,
          ),
      )
      .map((card) => card.key),
  );
};

/**
 * The rooms the right edge of the box cuts in two at rest: not drawn, a
 * room shows whole or not at all. The floors do not line up, so no edge
 * clears them all. More to the right leads to them.
 */
const beyond = computed((): ReadonlySet<string> => {
  const width = atRest.value?.width ?? 0;
  if (!restingAcross.value || width === 0) {
    return new Set();
  }
  return cutInTwo(view.value, width);
});

/**
 * The rooms, and the empty floors, the box shows across now, by where each
 * ends, top first. An empty floor is never cut in two either.
 */
const blocksShown = (at: View, hidden: ReadonlySet<string>): Block[] => {
  const width = atRest.value?.width ?? 0;
  const across = (box: { x: number; width: number }) =>
    at.x + box.x * at.scale < width &&
    at.x + (box.x + box.width) * at.scale > 0;
  return [
    ...cards.value.filter((card) => !hidden.has(card.key) && across(card)),
    ...props.layout.emptyFloors
      .filter(across)
      .map((empty) => ({ top: empty.y, bottom: empty.y + empty.height })),
  ]
    .map(({ top, bottom }) => ({ top, bottom }))
    .sort((one, other) => one.bottom - other.bottom);
};

/**
 * How tall the box is with `readable`: all the room there is when the
 * picture fits at rest, nothing cut. Taller than the room: cut under the
 * last room that shows whole, see `restingHeight`, and More below leads on.
 */
const boxHeight = computed(() => {
  if (!atRest.value) {
    return props.readable?.room ?? 0;
  }
  const { room, width, rest } = atRest.value;
  // The ground line is drawn, the air under it is not: it may go.
  return restingHeight(
    size.value.height - AIR_UNDER + GROUND_LINE,
    blocksShown(rest, cutInTwo(rest, width)),
    rest,
    room,
    CUT_ROOM,
  );
});

/** What the box shows across now. */
const blocks = computed(() => blocksShown(view.value, beyond.value));

/** The rooms below the box, not whole in view. Only with `readable`. */
const below = computed(() =>
  props.readable && boxHeight.value > 0
    ? blocksBelow(blocks.value, view.value, boxHeight.value)
    : [],
);

/** The rooms past the right edge of the box, not whole in view. */
const right = computed(() => {
  const width = atRest.value?.width ?? 0;
  if (width === 0) {
    return [];
  }
  const { x, scale } = view.value;
  return cards.value
    .filter((card) => x + (card.x + card.width) * scale > width + 0.5)
    .sort((one, other) => one.x - other.x);
});

/**
 * Moves the picture left just far enough to show the next room on the
 * right whole, never past its start. A room wider than the box shows its
 * start first, its end on the next press, like More below.
 */
const showRight = () => {
  const next = right.value[0];
  const width = atRest.value?.width ?? 0;
  if (next === undefined) {
    return;
  }

  const { x, scale } = view.value;
  const start = x + next.x * scale;
  const end = x + (next.x + next.width) * scale;
  const toItsEnd = end - (width - FIT_MARGIN);
  const toItsStart = start - FIT_MARGIN;
  panBy(-(toItsStart > 0.5 ? Math.min(toItsEnd, toItsStart) : toItsEnd), 0);
};

/** Moves the picture up just far enough to show the next room whole. */
const showNext = () => {
  const next = below.value[0];
  if (next === undefined) {
    return;
  }
  panBy(
    0,
    panToNext(blocks.value[next]!, view.value, boxHeight.value, CUT_ROOM),
  );
};

/** For the page to put in its frame under the picture, with `readable`. */
const belowCount = computed(() => below.value.length);
const rightCount = computed(() => right.value.length);

defineExpose({
  belowCount,
  rightCount,
  showRight,
  showNext,
  zoomIn,
  zoomOut,
  fit,
  canZoomIn,
  canZoomOut,
  // For the frame under the picture: it passes the keyboard and a
  // pointer that comes up over it on to the picture.
  handlers,
});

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
// their heights.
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
  const next = nextSaid(props.said ?? new Map(), measured, props.layout.tiles);
  if (next) {
    emit("update:said", next);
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
    :data-readable="readable ? '' : undefined"
    :style="
      readable && boxHeight > 0
        ? {
            height: `${boxHeight}px`,
            minHeight: 0,
            flex: 'none',
          }
        : undefined
    "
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
          class="xray-rail absolute hover:underline"
          v-bind="railAt(rail)"
          :aria-label="
            t('xray.connections.floor.open', { floor: rail.floor.name })
          "
          :data-xray-floor-link="rail.floor.id"
        >
          {{ rail.floor.name }}
          <small>{{
            t("xray.floor_devices", { count: rail.floor.devices })
          }}</small>
          <small
            v-if="railNote?.(rail.floor)"
            class="xray-rail-note"
            data-xray-rail-note
          >
            <UIcon :name="railNote(rail.floor)!.icon" class="size-3.5" />
            {{ railNote(rail.floor)!.text }}
          </small>
        </RouterLink>
        <div
          v-else
          class="xray-rail absolute"
          v-bind="railAt(rail)"
          aria-hidden="true"
        >
          {{ rail.floor.name }}
          <small>{{
            t("xray.floor_devices", { count: rail.floor.devices })
          }}</small>
          <small
            v-if="railNote?.(rail.floor)"
            class="xray-rail-note"
            data-xray-rail-note
          >
            <UIcon :name="railNote(rail.floor)!.icon" class="size-3.5" />
            {{ railNote(rail.floor)!.text }}
          </small>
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
        <span aria-hidden="true" data-xray-small>{{
          t("xray.empty_floor")
        }}</span>
      </div>

      <template v-for="tile in layout.tiles" :key="tile.area.id">
        <slot
          name="tile"
          :tile="tile"
          :floor="floorOf.get(tile.area.id)"
          :heard="heardOf(tile.area)"
          :beyond="beyond.has(tile.area.id)"
        >
          <XrayTile
            :tile="tile"
            :floor="floorOf.get(tile.area.id)"
            :heard="heardOf(tile.area)"
          />
        </slot>
      </template>

      <component
        :is="cornerShare ? 'section' : 'RouterLink'"
        v-if="layout.corner"
        v-bind="
          cornerShare
            ? {}
            : {
                to: { path: '/xray/no-room', query: keptQuery(route.query) },
                draggable: 'false',
              }
        "
        class="xray-corner absolute flex flex-col"
        :style="place(layout.corner)"
        :aria-label="
          cornerLabel ??
          (cornerShare
            ? `${t('xray.corner.title')}. ${cornerShare.text}`
            : t('xray.corner.label', { count: home.noRoom.length }))
        "
        :data-faded="cornerShare?.faded ? '' : undefined"
        :data-fine="cornerFine ? '' : undefined"
        :data-beyond="beyond.has(CORNER) ? '' : undefined"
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
          <span v-if="!cornerShare" class="xray-count ms-auto">{{
            home.noRoom.length
          }}</span>
        </span>
        <!-- Its own line: beside the name it does not fit a narrow corner. -->
        <span
          v-if="cornerShare"
          class="mt-0.5 text-[13px] leading-[18px] text-(--xray-muted)"
          aria-hidden="true"
          data-xray-corner-share
        >
          {{ cornerShare.text }}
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
        <slot v-if="!cornerShare" name="corner-foot">
          <span
            class="mt-auto flex items-center gap-1 pt-2 text-[12px] font-semibold text-(--xray-primary)"
            aria-hidden="true"
            data-xray-small
          >
            {{ t("xray.corner.give") }}
            <UIcon name="i-mdi-chevron-right" class="size-3.5" />
          </span>
        </slot>
      </component>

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
          class="mt-1 text-xs leading-snug text-(--xray-dimmed)"
          data-xray-small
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
    <slot name="top">
      <div
        class="xray-float absolute top-4 left-4 flex h-11 items-center gap-1.5 px-3.5 text-sm font-semibold text-(--xray-highlighted)"
      >
        <UIcon name="i-mdi-home-outline" class="size-4 text-(--xray-dimmed)" />
        {{ t("xray.whole_home") }}
      </div>
    </slot>

    <div
      v-if="!readable"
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

    <slot v-if="!readable" name="legend">
      <ul
        class="xray-float absolute bottom-4 left-4 flex max-w-[calc(100%-6rem)] flex-wrap items-center gap-x-2.5 gap-y-1 px-2.5 py-2 text-xs sm:gap-x-4 sm:gap-y-1.5 sm:px-3.5 sm:py-2.5 sm:text-[12.5px] font-semibold text-(--xray-text)"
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
