<script setup lang="ts">
/**
 * What leans on a hub, as a picture: the hub, a line to the devices behind
 * it by floor, and from those a line to each group of places that lean on
 * them. A summary per group: the list has every place, and every device.
 *
 * Never by colour alone: each group's line has a stroke of its own, the
 * strokes of the device page. What is not sure is drawn apart: the places
 * that reach it through a room dotted, those that may find another way
 * dashed. Nothing is drawn to what I could not read.
 *
 * Pans and zooms like the other pictures in X-ray. At rest it never
 * shrinks text below what reads, and the box ends under the last whole
 * card: the rest is a pan away. The zoom buttons sit over the hub's
 * column, empty under the hub, so they never cover a card. The lines
 * follow where the cards are, measured in the picture, not on the screen.
 */
import type { XrayDevice } from "@spook/shared/websocket/xray-overview";
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  useTemplateRef,
  watch,
} from "vue";
import {
  FIT_MARGIN,
  fitView,
  type Size,
  usePanZoom,
  type View,
} from "../../composables/pan-zoom";
import { useStrings } from "../../composables/strings";
import { useHass } from "../../hass";
import type { Icon } from "../../spook-icons";
import { deviceIconOf } from "../../xray-area-icons";
import {
  type Block,
  blocksBelow,
  cutsThrough,
  hubLineY,
  hubOnlyLine,
  panPastCut,
  panToNext,
  wholeCut,
  type HubReading,
  type HubRow,
} from "../../xray-hub";
import { someNames } from "../../xray-hub-words";
import { GROUP_ICONS } from "../../xray-impact-words";

const props = defineProps<{
  reading: HubReading;
  hub: { id: string; name: string; icon: Icon };
  /** Where the hub is, in words. */
  where: string;
  /** Its network, like Zigbee. */
  network?: string;
}>();
const t = useStrings();
const hass = useHass();
const language = computed(() => hass.value.language || "en");

/** At most this many devices drawn on one floor: the list has them all. */
const FLOOR_SHOWN = 12;

/**
 * The smallest text in the picture, in CSS pixels, and the smallest it may
 * be on the screen (#2759): the fit never shrinks the picture below what
 * keeps it there. What does not fit then is reached by panning.
 */
const SMALLEST_TEXT = 13;
const READABLE_TEXT = 12;
const READABLE_SCALE = READABLE_TEXT / SMALLEST_TEXT;

/**
 * Room kept under the last whole card, when the picture is cut: less than
 * the gap between the cards, so none of the next one shows.
 */
const CUT_ROOM = 16;

/** How far over the Behind card the line of what names the hub runs. */
const HUB_ONLY_ABOVE = 12;

/** How far from its corners the lines leave the Behind card. */
const FAN_EDGE = 24;

/** One card on the right: a group of places, or what is not sure. */
interface Card {
  key: string;
  /** How its line is drawn. */
  line: string;
  icon: Icon;
  title: string;
  text: string;
  like?: string;
  dashed?: boolean;
}

const placeNames = (rows: readonly HubRow[]) =>
  someNames(
    rows.map((row) => row.place.name),
    language.value,
    t,
  );

const cards = computed<Card[]>(() => {
  const groups = props.reading.groups.map((group) => ({
    key: group.key,
    line: group.key,
    icon: GROUP_ICONS[group.key],
    title: t(`xray.uses.hub.groups.${group.key}.title`, {
      count: group.rows.length,
    }),
    text: t(`xray.uses.hub.groups.${group.key}.text`),
    // A few, like every card: the list has every dashboard. A card that
    // grows past the box would hide its own title on the way down.
    like:
      group.key === "shows"
        ? someNames(
            group.rows.map((row) =>
              t("xray.uses.hub.dashboard", {
                name: row.place.name,
                count: row.place.devices?.length ?? 0,
              }),
            ),
            language.value,
            t,
          )
        : t("xray.uses.hub.like", { names: placeNames(group.rows) }),
  }));

  const unsure: Card[] = [];
  if (props.reading.reached.length > 0) {
    unsure.push({
      key: "reached",
      line: "reached",
      icon: "i-mdi-floor-plan",
      title: t("xray.uses.hub.reached.title", {
        count: props.reading.reached.length,
      }),
      text: t("xray.uses.hub.reached.text"),
      like: t("xray.uses.hub.like", {
        names: placeNames(props.reading.reached),
      }),
      dashed: true,
    });
  }
  if (props.reading.mayFindWayPlaces.length > 0) {
    unsure.push({
      key: "may",
      line: "may",
      icon: "i-mdi-swap-horizontal",
      title: t("xray.uses.hub.may.title", {
        count: props.reading.mayFindWayPlaces.length,
      }),
      text: t("xray.uses.hub.may.text"),
      like: t("xray.uses.hub.like", {
        names: placeNames(props.reading.mayFindWayPlaces),
      }),
      dashed: true,
    });
  }
  // What names the hub itself first: it leans on the hub, not on what is
  // behind it.
  const itself: Card[] =
    props.reading.hubOnly.length > 0
      ? [
          {
            key: "hub_only",
            line: "names",
            icon: "i-mdi-router-wireless",
            title: t("xray.uses.hub.hub_only.title", {
              device: props.hub.name,
              count: props.reading.hubOnly.length,
            }),
            text: t("xray.uses.hub.hub_only.text"),
            like: t("xray.uses.hub.like", {
              names: someNames(
                props.reading.hubOnly.map(({ place }) => place.name),
                language.value,
                t,
              ),
            }),
          },
        ]
      : [];
  return [...itself, ...groups, ...unsure];
});

const floorName = (floor: HubReading["floors"][number]) =>
  floor.name ??
  (floor.rooms.some((room) => room.id === null)
    ? t("xray.uses.hub.no_room")
    : t("xray.uses.hub.no_floor"));

const floorDevices = (floor: HubReading["floors"][number]) =>
  floor.rooms.flatMap((room) => room.devices);

const shownOf = (floor: HubReading["floors"][number]): XrayDevice[] =>
  floorDevices(floor).slice(0, FLOOR_SHOWN);

// The picture, its size measured once it is drawn: the cards wrap their
// words, so its size is what the page makes of them.
const room = useTemplateRef<HTMLElement>("room");
const box = useTemplateRef<HTMLElement>("box");
const world = useTemplateRef<HTMLElement>("world");
const hubNode = useTemplateRef<HTMLElement>("hubNode");
const behindCard = useTemplateRef<HTMLElement>("behindCard");
const size = ref({ width: 0, height: 0 });
/** The room the page has for the picture, before it is cut. */
const roomSize = ref({ width: 0, height: 0 });
/** Where the Behind card and each card are, top to bottom, in the picture. */
const behindBlock = ref<Block>({ top: 0, bottom: 0 });
const cardBlocks = ref<Block[]>([]);

/**
 * How the picture shows at rest: from the top, as large as fits, never so
 * small the text is hard to read, never larger than life. A picture
 * wider than the room starts at its start: the hub comes first.
 */
const restView = (picture: Size, space: Size): View => {
  const scale = Math.min(
    1,
    Math.max(READABLE_SCALE, fitView(picture, space, 0).scale),
  );
  const left = (space.width - picture.width * scale) / 2;
  return { scale, x: Math.max(FIT_MARGIN, left), y: 0 };
};

/**
 * Where the picture ends, when it is taller than the room at rest: under
 * the last card that shows whole, where that leaves little of the room
 * empty, see `wholeCut`.
 */
const cut = computed(() => {
  const space = roomSize.value;
  if (space.height === 0 || size.value.height === 0) {
    return undefined;
  }
  const rest = restView(size.value, space);
  if (rest.y + size.value.height * rest.scale <= space.height) {
    return undefined;
  }
  return wholeCut(
    behindBlock.value,
    cardBlocks.value,
    rest,
    space.height,
    CUT_ROOM,
  );
});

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
} = usePanZoom(box, size, {
  fit: (picture) => restView(picture, roomSize.value),
});

/**
 * How high the picture shows now: cut to whole cards at rest, the whole
 * room once moved. The box around it keeps its room, so the zoom stays put.
 */
const shownHeight = computed(() =>
  moved.value ? roomSize.value.height : (cut.value ?? roomSize.value.height),
);

/**
 * Every block, by where it ends, top first: the cards and the Behind card,
 * which can be the one that runs past the cut.
 */
const blocks = computed(() =>
  [behindBlock.value, ...cardBlocks.value].sort(
    (one, other) => one.bottom - other.bottom,
  ),
);

/** The blocks below where the picture ends, not whole in view. */
const below = computed(() =>
  shownHeight.value === 0
    ? []
    : blocksBelow(blocks.value, view.value, shownHeight.value),
);

/** Whether the picture runs on past where it ends, through a card. */
const runsOn = computed(
  () =>
    shownHeight.value > 0 &&
    cutsThrough(blocks.value, view.value, shownHeight.value),
);

/** The cut never scrolls, like the box: the picture pans instead. */
const toTheTop = (event: Event) => {
  const shown = event.currentTarget as HTMLElement;
  shown.scrollTop = 0;
  shown.scrollLeft = 0;
};

/** Moves the picture up just far enough to show the next block whole. */
const showNext = () => {
  const next = below.value[0];
  if (next === undefined) {
    return;
  }
  panBy(
    0,
    panPastCut(
      (height) => panToNext(blocks.value[next]!, view.value, height, CUT_ROOM),
      roomSize.value.height,
      shownHeight.value,
    ),
  );
};

interface Line {
  key: string;
  line: string;
  path: string;
}
const lines = ref<Line[]>([]);
const badge = ref<{ x: number; y: number } | undefined>();

/** Where an element is in the picture, whatever the zoom. */
const inWorld = (element: HTMLElement) => {
  const from = world.value!.getBoundingClientRect();
  const rect = element.getBoundingClientRect();
  const scale = view.value.scale || 1;
  return {
    left: (rect.left - from.left) / scale,
    right: (rect.right - from.left) / scale,
    top: (rect.top - from.top) / scale,
    height: rect.height / scale,
  };
};

const curve = (x0: number, y0: number, x1: number, y1: number) => {
  const bend = Math.max(30, (x1 - x0) / 2);
  return `M ${x0} ${y0} C ${x0 + bend} ${y0}, ${x1 - bend} ${y1}, ${x1} ${y1}`;
};

const measure = () => {
  if (!world.value || !hubNode.value || !behindCard.value) {
    return;
  }
  size.value = {
    width: world.value.offsetWidth,
    height: world.value.offsetHeight,
  };

  const hub = inWorld(hubNode.value);
  const behind = inWorld(behindCard.value);
  const hubY = hubLineY(hub, behind, FAN_EDGE);
  const behindY = behind.top + behind.height / 2;
  badge.value = { x: (hub.right + behind.left) / 2, y: hubY };

  const cardElements = [
    ...world.value.querySelectorAll<HTMLElement>("[data-xray-hub-card]"),
  ];
  const cardBoxes = cardElements.map(inWorld);
  behindBlock.value = { top: behind.top, bottom: behind.top + behind.height };
  cardBlocks.value = cardBoxes.map((card) => ({
    top: card.top,
    bottom: card.top + card.height,
  }));

  // The lines fan out from one point, level with the middle of the cards
  // where the Behind card reaches, so each has a curve of its own.
  const cardsTop = cardBoxes[0]?.top ?? behind.top;
  const last = cardBoxes[cardBoxes.length - 1];
  const cardsMiddle = last ? (cardsTop + last.top + last.height) / 2 : behindY;
  const fanY = Math.min(
    Math.max(cardsMiddle, behind.top + FAN_EDGE),
    behind.top + behind.height - FAN_EDGE,
  );
  lines.value = [
    {
      key: "behind",
      line: "behind",
      // Level: it never runs through the hub's name.
      path: `M ${hub.right} ${hubY} H ${behind.left}`,
    },
    ...cardElements.map((card, index) => {
      const to = cardBoxes[index]!;
      const key = card.dataset.xrayHubCard!;
      return {
        key,
        line: card.dataset.line!,
        // What names the hub itself leans on the hub, not on what is
        // behind it: its line comes from the hub, over the Behind card.
        path:
          key === "hub_only"
            ? hubOnlyLine(hub, behind, to, HUB_ONLY_ABOVE).path
            : curve(behind.right, fanY, to.left, to.top + to.height / 2),
      };
    }),
  ];
};

let observer: ResizeObserver | undefined;
const measureRoom = () => {
  if (room.value) {
    roomSize.value = {
      width: room.value.clientWidth,
      height: room.value.clientHeight,
    };
  }
};

onMounted(() => {
  measureRoom();
  void nextTick(measure);
  if (typeof ResizeObserver !== "undefined" && world.value && room.value) {
    observer = new ResizeObserver(() => {
      measureRoom();
      measure();
    });
    observer.observe(world.value);
    observer.observe(room.value);
  }
});
onBeforeUnmount(() => observer?.disconnect());
watch(
  () => props.reading,
  () => void nextTick(measure),
);
</script>

<template>
  <div ref="room" class="xray-hub-room">
    <div
      ref="box"
      class="xray-canvas xray-hub-box relative overflow-hidden select-none"
      tabindex="0"
      role="group"
      :aria-label="t('xray.uses.hub.canvas_label', { device: hub.name })"
      data-xray-hub-canvas
      v-on="handlers"
      @click.capture="onClickCapture"
    >
      <!-- The cut, like the one of the whole home: see `XrayPicture`. -->
      <div
        class="absolute inset-x-0 top-0 overflow-hidden"
        :style="{ height: shownHeight > 0 ? `${shownHeight}px` : '100%' }"
        data-xray-cut
        :data-runs-on="runsOn ? '' : undefined"
        @scroll="toTheTop"
      >
        <div
          ref="world"
          class="xray-world xray-hub-world absolute top-0 left-0 flex items-start gap-10 p-6"
          :class="{ gliding }"
          :style="{ transform }"
          data-xray-world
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
              :data-group="line.line"
            />
          </svg>
          <span
            v-if="badge"
            class="xray-hub-badge"
            :style="{ left: `${badge.x}px`, top: `${badge.y}px` }"
            aria-hidden="true"
          >
            {{ reading.behind }}
          </span>

          <div
            class="flex w-32 shrink-0 flex-col items-center gap-1.5 text-center"
          >
            <span ref="hubNode" class="xray-impact-device" data-xray-hub-node>
              <UIcon :name="hub.icon" class="size-6" />
            </span>
            <span class="text-[14px] font-semibold text-(--xray-highlighted)">
              {{ hub.name }}
            </span>
            <span class="text-[13px] text-(--xray-muted)">{{ where }}</span>
          </div>

          <section
            ref="behindCard"
            class="xray-impact-room w-80 shrink-0"
            :aria-label="
              t('xray.uses.hub.behind_title', { count: reading.behind })
            "
            data-xray-hub-behind
          >
            <h3 class="text-[17px] font-semibold text-(--xray-highlighted)">
              {{ t("xray.uses.hub.behind_title", { count: reading.behind }) }}
            </h3>
            <p class="mt-1 text-[13px] text-(--xray-muted)">
              {{ t("xray.uses.hub.behind_text", { device: hub.name }) }}
            </p>
            <div
              v-for="floor in reading.floors"
              :key="floor.id ?? floorName(floor)"
              class="mt-5"
              data-xray-hub-floor
            >
              <p class="mb-2 text-[13px] font-semibold text-(--xray-text)">
                {{
                  t("xray.uses.hub.floor_line", {
                    floor: floorName(floor),
                    count: floor.devices,
                  })
                }}
              </p>
              <ul class="flex flex-wrap gap-1.5">
                <li
                  v-for="device in shownOf(floor)"
                  :key="device.id"
                  class="xray-impact-neighbour-icon"
                  :title="device.name"
                  :aria-label="device.name"
                  data-xray-hub-tile
                >
                  <UIcon
                    :name="deviceIconOf(device)"
                    class="size-4"
                    aria-hidden="true"
                  />
                </li>
                <li
                  v-if="floor.devices > FLOOR_SHOWN"
                  class="self-center text-[13px] text-(--xray-muted)"
                >
                  {{
                    t("xray.uses.hub.more", {
                      count: floor.devices - FLOOR_SHOWN,
                    })
                  }}
                </li>
              </ul>
            </div>
          </section>

          <div class="ml-14 flex w-96 shrink-0 flex-col gap-6">
            <p
              v-if="cards.length === 0"
              class="text-[13px] text-(--xray-muted)"
              data-xray-hub-nothing
            >
              {{ t("xray.uses.hub.nothing") }}
            </p>
            <article
              v-for="card in cards"
              :key="card.key"
              class="xray-impact-card xray-hub-card"
              :class="{ 'xray-hub-card-unsure': card.dashed }"
              :data-xray-hub-card="card.key"
              :data-line="card.line"
            >
              <div class="flex items-start gap-3 p-4">
                <span class="xray-impact-row-icon" aria-hidden="true">
                  <UIcon :name="card.icon" class="size-4" />
                </span>
                <div class="min-w-0">
                  <h3
                    class="text-[15px] font-semibold text-(--xray-highlighted)"
                  >
                    {{ card.title }}
                  </h3>
                  <p class="mt-0.5 text-[13px] text-(--xray-muted)">
                    {{ card.text }}
                    <template v-if="card.like">{{ card.like }}</template>
                  </p>
                </div>
              </div>
            </article>
          </div>
        </div>
      </div>

      <!-- On the box, not in the picture: it stays at the bottom. -->
      <UButton
        v-if="below.length > 0"
        class="xray-float absolute bottom-4 left-1/2 -translate-x-1/2"
        icon="i-mdi-chevron-down"
        color="neutral"
        variant="ghost"
        data-xray-hub-more-below
        @pointerdown.stop
        @wheel.stop
        @click="showNext"
      >
        {{ t("xray.uses.hub.more_below", { count: below.length }) }}
      </UButton>

      <div
        class="xray-float absolute bottom-4 left-4 flex flex-col p-1"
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
    </div>
  </div>
</template>
