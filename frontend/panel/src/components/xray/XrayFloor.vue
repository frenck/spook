<script setup lang="ts">
/**
 * One floor through the Connections lens: its rooms side by side, every
 * device by name, and every way in at once. On each trunk, how many lean
 * on it. Over the rooms, what comes in from the floors above and below;
 * under them, what has no floor.
 *
 * The overview and the links, both followed live. Only this lens has a
 * floor: the others lead back to the whole home.
 */
import { computed, onBeforeUnmount, ref, useTemplateRef, watch } from "vue";
import { useRoute } from "vue-router";
import {
  FIT_MARGIN,
  fitScale,
  fitWidth,
  type Size,
  usePanZoom,
} from "../../composables/pan-zoom";
import { useStrings } from "../../composables/strings";
import { useXrayOverview } from "../../composables/xray";
import { keptQuery } from "../../composables/xray-lens";
import { useXrayLinks } from "../../composables/xray-links";
import { useXrayView } from "../../composables/xray-view";
import { areaIcon } from "../../area-icons";
import { useHass } from "../../hass";
import { readHome } from "../../xray";
import { deviceIcon } from "../../xray-area-icons";
import {
  isProtocol,
  isWeak,
  readConnections,
  type Protocol,
} from "../../xray-connections";
import {
  readFloor,
  type Crossing,
  type FloorEnd,
  type FloorLine,
} from "../../xray-connections-floor";
import {
  type FloorSizes,
  layoutFloor,
  STRIP_HEIGHT,
} from "../../xray-connections-floor-layout";
import { WAY_ICONS } from "../../xray-connections-icons";
import { protocolName } from "../../xray-connections-words";
import { focusPath } from "../../xray-focus";
import SpookGhost from "../SpookGhost.vue";
import XrayBar from "./XrayBar.vue";
import XrayConnectionsList from "./XrayConnectionsList.vue";
import XrayConnectionsSide from "./XrayConnectionsSide.vue";
import XrayProblem from "./XrayProblem.vue";
import type { SideWords } from "./xray-side-words";

const props = defineProps<{ floorId: string }>();
const t = useStrings();
const hass = useHass();
const route = useRoute();
const { view, remember } = useXrayView();

const overviewRead = useXrayOverview();
const linksRead = useXrayLinks();

// Whichever could not be read: trying again asks both.
const problem = computed(
  () => overviewRead.problem.value ?? linksRead.problem.value,
);
const retrying = computed(
  () => overviewRead.retrying.value || linksRead.retrying.value,
);
const retry = () => {
  if (overviewRead.problem.value) {
    overviewRead.retry();
  }
  if (linksRead.problem.value) {
    linksRead.retry();
  }
};

// Back where it came from, through the same lens and in the same view.
const wholeHome = computed(() => ({
  path: "/xray",
  query: keptQuery(route.query),
}));

const home = computed(() =>
  overviewRead.overview.value
    ? readHome(overviewRead.overview.value)
    : undefined,
);

const floor = computed(() => {
  const overview = overviewRead.overview.value;
  const links = linksRead.links.value;
  if (!home.value || !overview || !links) {
    return undefined;
  }
  return readFloor(
    home.value,
    overview,
    links,
    readConnections(home.value, overview, links),
    props.floorId,
  );
});

const loading = computed(
  () => !overviewRead.overview.value || !linksRead.links.value,
);

// What the strips and the band say wraps, never cut off: the page measures
// how tall it is drawn and lays the floor out again around it.
const sizes = ref<FloorSizes>({});

const picture = computed(() =>
  floor.value ? layoutFloor(floor.value, sizes.value) : undefined,
);

/** One network on its own, or all of them. */
const only = ref<Protocol>();
watch(floor, (now) => {
  if (
    only.value !== undefined &&
    now !== undefined &&
    !now.connections.protocols.some(
      (summary) => summary.protocol === only.value,
    )
  ) {
    only.value = undefined;
  }
});
const faded = (way: string) =>
  only.value !== undefined && way !== only.value ? true : undefined;

const list = (names: string[]) =>
  new Intl.ListFormat(hass.value.language || "en", {
    type: "conjunction",
  }).format(names);

/** What comes in from elsewhere, in whole sentences. */
const crossingWords = (crossing: Crossing) =>
  crossing.devices === 0
    ? t("xray.connections.floor.goes_on")
    : [
        t("xray.connections.floor.crossing", { count: crossing.devices }),
        ...crossing.through.map((entry) =>
          t("xray.connections.floor.through", {
            device: entry.name,
            count: entry.count,
          }),
        ),
      ].join(" ");

/** The floors above, over the rooms, and below, under them. */
const strips = computed(() => {
  const read = floor.value;
  const placed = picture.value;
  if (!read || !placed) {
    return [];
  }
  return [
    {
      key: "above",
      box: placed.above,
      crossing: read.above,
      icon: "i-mdi-arrow-up",
    },
    {
      key: "below",
      box: placed.below,
      crossing: read.below,
      icon: "i-mdi-arrow-down",
    },
  ].flatMap(({ box, crossing, ...strip }) =>
    box && crossing ? [{ ...strip, box, crossing }] : [],
  );
});

const looseNames = computed(() => {
  const loose = floor.value?.loose;
  if (!loose) {
    return "";
  }
  return list([
    ...loose.names,
    ...(loose.noRoom ? [t("xray.corner.title")] : []),
  ]);
});

/** One end of a line, by name, as a sentence says it. */
const endName = (end: FloorEnd): string => {
  if (end.kind === "device") {
    return floor.value?.connections.devices.get(end.id)?.name ?? "";
  }
  if (end.kind === "node") {
    return end.name;
  }
  if (end.kind === "above") {
    return t("xray.connections.floor.upstairs");
  }
  if (end.kind === "below") {
    return t("xray.connections.floor.downstairs");
  }
  return looseNames.value;
};

/** A count on a line, for whoever cannot see the line it is on. */
const leanText = (line: FloorLine) =>
  t("xray.connections.floor.lean_link", {
    from: endName(line.from),
    to: endName(line.to),
    count: line.behind.length,
  });

const words = computed((): SideWords | undefined => {
  const read = floor.value;
  if (!read) {
    return undefined;
  }
  const lead = t("xray.connections.floor.lead", {
    devices: read.connections.devices.size,
    rooms: read.rooms.length,
  });
  const homeHere =
    read.homeEnds.length > 0 ? ` ${t("xray.connections.floor.home_here")}` : "";

  // Nothing carries others only where the way of every device is known:
  // each that talks over a network leans on a line here, or is where a
  // network reaches Home Assistant. One heard only, like over Bluetooth,
  // may still pass others on.
  const counted = new Set([
    ...read.lines
      .filter((line) => line.protocol !== "bluetooth")
      .flatMap((line) => line.behind),
    ...read.homeEnds,
  ]);
  const uncounted = [...read.connections.devices.values()].filter(
    (device) =>
      isProtocol(device.way) && !counted.has(device.radio ?? device.id),
  );
  // A bridge that only says whether it reaches its devices, like a Hue
  // Bridge, is said by name: its devices do not make the rest unknown.
  const reachedBy = new Map<string, number>();
  for (const device of uncounted) {
    if (device.says) {
      reachedBy.set(device.says.by, (reachedBy.get(device.says.by) ?? 0) + 1);
    }
  }
  const unknown = uncounted.some((device) => !device.says);
  // No network here says which way: the ghost says why, once. Where only a
  // bridge speaks, its own sentence below is all there is to say: it tells
  // whether it reaches a device, not how well. Where nobody speaks at all,
  // the ghost still says why. That the networks say how well, only when one
  // here does: a network not loaded, or a bridge's word, says nothing of it.
  const heard = read.connections.protocols.some((summary) => summary.heard);
  let say = read.noTrunks
    ? unknown || reachedBy.size === 0
      ? t(
          heard
            ? "xray.connections.floor.no_trunks"
            : "xray.connections.floor.say_unknown",
        )
      : ""
    : t(
        unknown
          ? "xray.connections.floor.say_unknown"
          : reachedBy.size > 0
            ? "xray.connections.floor.say_none_known"
            : "xray.connections.floor.say_none",
      );
  const busiest = read.busiest;
  if (busiest) {
    const count = busiest.behind.length;
    const { from, to } = busiest;
    const nameOf = (id: string) => read.connections.devices.get(id)?.name ?? "";
    if (from.kind === "device") {
      const device = nameOf(from.id);
      if (to.kind === "device") {
        say = t("xray.connections.floor.say", {
          device,
          count,
          to: nameOf(to.id),
        });
      } else if (to.kind === "node") {
        say = t("xray.connections.floor.say", { device, count, to: to.name });
      } else if (to.kind === "above") {
        say = t("xray.connections.floor.say_up", { device, count });
      } else if (to.kind === "below") {
        say = t("xray.connections.floor.say_down", { device, count });
      } else {
        // The areas on no floor it leads to, by name.
        say = t("xray.connections.floor.say", {
          device,
          count,
          to: looseNames.value,
        });
      }
    } else if (to.kind === "device") {
      // Only a line coming in: the device here it comes in through.
      const device = nameOf(to.id);
      if (from.kind === "above") {
        say = t("xray.connections.floor.say_in_above", { device, count });
      } else if (from.kind === "below") {
        say = t("xray.connections.floor.say_in_below", { device, count });
      } else {
        say = t("xray.connections.floor.say_in", {
          device,
          count,
          from: from.kind === "node" ? from.name : looseNames.value,
        });
      }
    }
  }

  for (const [by, count] of reachedBy) {
    say += ` ${t("xray.connections.floor.say_reach_only", { by, count })}`;
  }

  return {
    title: read.floor.name,
    lead: `${lead}${homeHere}`,
    say: say.trim(),
    waysUnsaid: read.noTrunks,
  };
});

/** Nodes without a device: what they are, as far as I can tell. */
const nodeText = (protocol: Protocol, isHome: boolean) =>
  t(
    isHome ? "xray.connections.floor.node_home" : "xray.connections.floor.node",
    { network: protocolName(protocol, t) },
  );

// Under the legend, the picture goes on a little: it pans clear of it.
const BOTTOM = 80;

const box = useTemplateRef<HTMLElement>("box");
const size = computed(() => ({
  width: picture.value?.width ?? 0,
  height: (picture.value?.height ?? 0) + BOTTOM,
}));
// What floats over the picture: where you are, the lenses and the
// networks. As tall as it is drawn: on a narrow screen it stacks.
const bar = useTemplateRef<HTMLElement>("bar");
const barHeight = ref(94);
// The bar's own distance from the top, and some air under it.
const BAR_TOP = 16;
const BAR_GAP = 14;

// The bar shows once the floor is read, not when the page mounts.
watch(bar, (element, _, onCleanup) => {
  if (!element || typeof ResizeObserver === "undefined") {
    return;
  }
  const observer = new ResizeObserver(() => {
    barHeight.value = element.offsetHeight || barHeight.value;
  });
  observer.observe(element);
  onCleanup(() => observer.disconnect());
});

const underTheBar = computed(() => BAR_TOP + barHeight.value + BAR_GAP);

// Fills the width, right under the bar. The smallest a name gets is 11 px
// of its 13: a floor wider than that pans. Every line on a floor ends at
// Home Assistant: a floor too wide for the box opens on the end where it is.
const FIT = { smallest: 11 / 13, largest: 1.15 };
const fitFloor = (placed: Size, space: Size) =>
  fitWidth({ top: underTheBar.value, ...FIT })(
    placed,
    space,
    picture.value?.home,
  );
const {
  view: placing,
  transform,
  gliding,
  zoomIn,
  zoomOut,
  fit,
  canZoomIn,
  canZoomOut,
  handlers,
  onClickCapture,
} = usePanZoom(box, size, { fit: fitFloor, top: underTheBar });

const WIDTH = { strong: 2.6, medium: 1.6, weak: 2, none: 2 };
const widthOf = (strength: string | null) =>
  WIDTH[(strength ?? "medium") as keyof typeof WIDTH] ?? 1.6;
const DASH: Partial<Record<string, string>> = { weak: "0.1 6", none: "7 6" };
const dashOf = (strength: string | null, probably: boolean) =>
  DASH[strength ?? ""] ?? (probably ? "6 5" : undefined);

const deviceLink = (id: string) => ({
  path: focusPath(id),
  query: keptQuery(route.query),
});

const STRIP_MARGIN = 16;
/**
 * How far into the picture the box's left edge is: a strip's words start
 * there, so the floor it names stays in view while the picture pans.
 */
const stripInset = computed(() =>
  Math.max(0, (STRIP_MARGIN - placing.value.x) / placing.value.scale),
);

// The box's width, for how wide a strip's words wrap.
const boxWidth = ref(0);
watch(box, (element, _, onCleanup) => {
  if (!element || typeof ResizeObserver === "undefined") {
    return;
  }
  const observer = new ResizeObserver(() => {
    boxWidth.value = element.clientWidth;
  });
  observer.observe(element);
  onCleanup(() => observer.disconnect());
});

/**
 * A strip's words wrap to the width in view at the floor's fit, not to
 * where the picture is panned: panning slides them, it never wraps them
 * again. In view is the box less the room the fit keeps on both sides.
 */
const stripText = computed(() => {
  const width = picture.value?.width ?? 0;
  const inView = boxWidth.value
    ? (boxWidth.value - 2 * FIT_MARGIN) / fitScale(FIT, width, boxWidth.value)
    : width;
  return Math.max(0, Math.min(width, inView) - 2 * STRIP_MARGIN);
});
// The arrow before a strip's words, and the gap after it.
const STRIP_ICON = 30;
const stripStart = (strip: { width: number }) =>
  STRIP_MARGIN +
  Math.max(
    0,
    Math.min(
      stripInset.value,
      strip.width - 2 * STRIP_MARGIN - stripText.value,
    ),
  );

// Measures what wraps: the strips, and the words in the band under the
// rooms, with the room the band keeps around them.
const BAND_PADDING = 24;
const world = useTemplateRef<HTMLElement>("world");
let measuring: ResizeObserver | undefined;
const tallest = (root: HTMLElement, selector: string) =>
  Math.max(
    0,
    ...[...root.querySelectorAll<HTMLElement>(selector)].map(
      (element) => element.offsetHeight,
    ),
  );
const measure = () => {
  const root = world.value;
  if (!root) {
    return;
  }
  const measured = {
    above: tallest(root, "[data-xray-floor-strip=above]"),
    below: tallest(root, "[data-xray-floor-strip=below]"),
    band: tallest(root, "[data-xray-floor-measure]") + BAND_PADDING,
  };
  const now = sizes.value;
  if (
    measured.above !== now.above ||
    measured.below !== now.below ||
    measured.band !== now.band
  ) {
    sizes.value = measured;
  }
};
watch(
  [world, picture],
  ([root]) => {
    measuring?.disconnect();
    if (!root || typeof ResizeObserver === "undefined") {
      return;
    }
    measuring ??= new ResizeObserver(measure);
    for (const element of root.querySelectorAll<HTMLElement>(
      "[data-xray-floor-strip], [data-xray-floor-measure]",
    )) {
      measuring.observe(element);
    }
  },
  { flush: "post" },
);
onBeforeUnmount(() => measuring?.disconnect());

const place = (placed: {
  x: number;
  y: number;
  width: number;
  height: number;
}) => ({
  left: `${placed.x}px`,
  top: `${placed.y}px`,
  width: `${placed.width}px`,
  height: `${placed.height}px`,
});
</script>

<template>
  <div class="xray flex min-h-0 flex-1 flex-col" data-xray-page data-xray-floor>
    <XrayProblem
      v-if="problem"
      :problem="problem"
      :retrying="retrying"
      @retry="retry"
    />

    <div
      v-else-if="loading"
      class="flex flex-1 flex-col items-center justify-center gap-4 px-6 py-16 text-center"
      role="status"
      data-xray-loading
    >
      <SpookGhost :light="!hass.themes.darkMode" mood="looking" :size="72" />
      <p class="text-sm text-muted">{{ t("xray.loading") }}</p>
    </div>

    <div
      v-else-if="!floor || !picture || !words"
      class="mx-auto flex max-w-110 flex-1 flex-col items-center justify-center gap-3 px-6 py-16 text-center"
      data-xray-missing
    >
      <SpookGhost :light="!hass.themes.darkMode" mood="shrug" :size="72" />
      <h2 class="font-display text-lg font-bold text-highlighted">
        {{ t("xray.connections.floor.missing.title") }}
      </h2>
      <p class="text-sm text-muted">
        {{ t("xray.connections.floor.missing.text") }}
      </p>
      <UButton
        :to="wholeHome"
        color="neutral"
        variant="outline"
        icon="i-mdi-arrow-left"
        :label="t('xray.room.back')"
      />
    </div>

    <div
      v-else-if="floor.connections.devices.size === 0"
      class="mx-auto flex max-w-110 flex-1 flex-col items-center justify-center gap-3 px-6 py-16 text-center"
      data-xray-floor-empty
    >
      <SpookGhost :light="!hass.themes.darkMode" mood="shrug" :size="72" />
      <h2 class="font-display text-lg font-bold text-highlighted">
        {{ t("xray.connections.floor.empty.title") }}
      </h2>
      <p class="text-sm text-muted">
        {{ t("xray.connections.floor.empty.text") }}
      </p>
      <UButton
        :to="wholeHome"
        color="neutral"
        variant="outline"
        icon="i-mdi-arrow-left"
        :label="t('xray.room.back')"
      />
    </div>

    <div
      v-else-if="view === 'list'"
      class="min-h-0 flex-1 overflow-y-auto"
      data-xray-connections
    >
      <XrayConnectionsList :connections="floor.connections" :words="words">
        <template #bar>
          <nav
            class="flex items-center gap-1.5 text-sm"
            :aria-label="t('xray.room.where')"
          >
            <RouterLink
              :to="wholeHome"
              class="font-medium text-muted hover:text-highlighted"
            >
              {{ t("xray.whole_home") }}
            </RouterLink>
            <UIcon
              name="i-mdi-chevron-right"
              class="size-4 text-dimmed"
              aria-hidden="true"
            />
            <span class="font-semibold text-highlighted" aria-current="page">
              {{ floor.floor.name }}
            </span>
          </nav>
          <XrayBar
            lens="connections"
            :view="view"
            away="/xray"
            @choose="remember"
          />
        </template>
      </XrayConnectionsList>
    </div>

    <div
      v-else
      class="flex min-h-0 flex-1 flex-col lg:flex-row"
      data-xray-connections
    >
      <div
        class="relative flex h-[70dvh] shrink-0 lg:h-auto lg:min-w-0 lg:flex-1 lg:shrink"
      >
        <div
          ref="box"
          class="xray-canvas relative min-h-90 min-w-0 flex-1 overflow-hidden select-none"
          tabindex="0"
          role="group"
          :aria-label="
            t('xray.connections.floor.label', { floor: floor.floor.name })
          "
          v-on="handlers"
          @click.capture="onClickCapture"
        >
          <div
            ref="world"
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
              class="absolute"
              :style="{
                width: `${picture.width}px`,
                height: `${picture.height}px`,
              }"
            >
              <p
                v-for="strip in strips"
                :key="strip.key"
                class="xray-floor-band absolute flex items-center gap-2.5 py-3 text-[16px]"
                :style="{
                  ...place(strip.box),
                  height: undefined,
                  minHeight: `${STRIP_HEIGHT}px`,
                  paddingInlineStart: `${stripStart(strip.box)}px`,
                }"
                :data-xray-floor-strip="strip.key"
              >
                <UIcon
                  :name="strip.icon"
                  class="mt-0.5 size-5 shrink-0 self-start text-(--xray-dimmed)"
                  aria-hidden="true"
                />
                <span
                  class="break-words text-(--xray-text)"
                  :style="{ width: `${stripText - STRIP_ICON}px` }"
                >
                  <strong class="font-semibold text-(--xray-highlighted)">
                    {{ list(strip.crossing.names) }}
                  </strong>
                  {{ crossingWords(strip.crossing) }}
                </span>
              </p>

              <div
                v-for="room in picture.rooms"
                :key="room.area.id"
                class="xray-floor-room absolute"
                :style="place(room)"
                aria-hidden="true"
              />

              <svg
                class="pointer-events-none absolute inset-0 overflow-visible"
                :width="picture.width"
                :height="picture.height"
                aria-hidden="true"
                data-xray-floor-lines
              >
                <g
                  v-for="placed in picture.lines"
                  :key="placed.line.key"
                  :data-way="placed.line.protocol"
                  :opacity="faded(placed.line.protocol) ? 0.14 : undefined"
                >
                  <path
                    class="xray-backbone-halo"
                    :d="placed.d"
                    :stroke-width="widthOf(placed.line.strength) + 4"
                  />
                  <path
                    class="xray-backbone"
                    :d="placed.d"
                    :data-strength="placed.line.strength ?? 'unknown'"
                    :stroke-width="widthOf(placed.line.strength)"
                    :stroke-dasharray="
                      dashOf(placed.line.strength, placed.line.probably)
                    "
                  />
                </g>
                <path
                  v-for="(d, index) in picture.homeLines"
                  :key="index"
                  class="xray-floor-home-line"
                  :d="d"
                />
              </svg>

              <!-- Over the lines: the names of the rooms. -->
              <RouterLink
                v-for="room in picture.rooms"
                :key="`name:${room.area.id}`"
                :to="{
                  path: `/xray/area/${room.area.id}`,
                  query: keptQuery(route.query),
                }"
                class="xray-floor-title absolute flex h-7 items-center gap-2 text-[15px] font-semibold text-(--xray-highlighted)"
                :style="{
                  left: `${room.x + 14}px`,
                  top: `${room.y + 11}px`,
                  width: `${room.width - 28}px`,
                }"
                :data-xray-floor-room="room.area.id"
              >
                <UIcon
                  :name="areaIcon(room.area.icon)"
                  class="size-4.5 shrink-0 text-(--xray-muted)"
                />
                <span class="truncate">{{ room.area.name }}</span>
                <span class="ms-auto font-medium text-(--xray-muted)">
                  {{ room.count }}
                </span>
              </RouterLink>

              <RouterLink
                v-for="placed in picture.devices"
                :key="placed.device.id"
                :to="deviceLink(placed.device.id)"
                class="xray-floor-device"
                :style="{
                  left: `${placed.x}px`,
                  top: `${placed.y}px`,
                  opacity: faded(placed.device.way) ? 0.3 : undefined,
                }"
                :data-way="placed.device.way"
                :data-xray-floor-device="placed.device.id"
              >
                <span
                  class="xray-floor-icon"
                  :data-passes-on="placed.device.passesOn || undefined"
                  :data-weak="isWeak(placed.device.strength) || undefined"
                  :data-sleeps="
                    (placed.device.sleeps && !isWeak(placed.device.strength)) ||
                    undefined
                  "
                >
                  <UIcon :name="deviceIcon(placed.device)" class="size-5.5" />
                  <span class="xray-floor-way" aria-hidden="true">
                    <UIcon
                      :name="WAY_ICONS[placed.device.way]"
                      class="size-3"
                    />
                  </span>
                </span>
                <span class="xray-floor-name">{{ placed.device.name }}</span>
              </RouterLink>

              <!-- Over the icons: a count is never hidden under one. -->
              <template
                v-for="placed in picture.lines"
                :key="`lean:${placed.line.key}`"
              >
                <span
                  v-if="placed.counted"
                  class="xray-lean"
                  :style="{
                    left: `${placed.middle[0]}px`,
                    top: `${placed.middle[1]}px`,
                    opacity: faded(placed.line.protocol) ? 0.3 : undefined,
                  }"
                  :data-way="placed.line.protocol"
                  :title="
                    t('xray.connections.floor.lean', {
                      count: placed.line.behind.length,
                    })
                  "
                  data-xray-lean
                >
                  <UIcon
                    :name="WAY_ICONS[placed.line.protocol]"
                    class="size-3"
                    aria-hidden="true"
                  />
                  <span aria-hidden="true">{{
                    placed.line.behind.length
                  }}</span>
                  <!-- The picture is hidden from a screen reader: which link. -->
                  <span class="sr-only">{{ leanText(placed.line) }}</span>
                </span>
              </template>

              <span
                v-if="picture.home"
                class="xray-floor-ha"
                :style="{
                  left: `${picture.home.x}px`,
                  top: `${picture.home.y}px`,
                }"
                data-xray-floor-home
              >
                <span class="xray-floor-ha-name">
                  {{ t("xray.connections.floor.home") }}
                </span>
                <UIcon name="i-mdi-home-assistant" class="size-6" />
              </span>

              <section
                v-if="picture.loose && floor.loose"
                class="xray-floor-band absolute flex flex-col justify-center px-4 text-[14.5px]"
                :style="place(picture.loose)"
                data-xray-floor-loose
              >
                <div data-xray-floor-measure>
                  <strong
                    class="flex items-center gap-2 font-semibold text-(--xray-highlighted)"
                  >
                    <UIcon
                      name="i-mdi-arrow-down"
                      class="size-4 text-(--xray-dimmed)"
                      aria-hidden="true"
                    />
                    {{ t("xray.connections.floor.not_on_floor") }}
                  </strong>
                  <span class="block ps-6 break-words text-(--xray-muted)">
                    {{ looseNames }}. {{ crossingWords(floor.loose) }}
                  </span>
                </div>
              </section>

              <section
                v-for="placed in picture.nodes"
                :key="placed.node.key"
                class="xray-floor-band absolute flex items-center gap-3 ps-3 pe-4 text-[14.5px]"
                :style="place(placed)"
                :data-way="placed.node.protocol"
                data-xray-floor-node
              >
                <span class="xray-floor-icon shrink-0" data-passes-on>
                  <UIcon
                    :name="WAY_ICONS[placed.node.protocol]"
                    class="size-5"
                  />
                </span>
                <span class="min-w-0" data-xray-floor-measure>
                  <strong
                    class="block font-semibold break-words text-(--xray-highlighted)"
                  >
                    {{ placed.node.name }}
                  </strong>
                  <span class="block text-(--xray-muted)">
                    {{ nodeText(placed.node.protocol, placed.node.home) }}
                  </span>
                </span>
              </section>
            </div>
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
            class="xray-float absolute bottom-4 left-4 flex max-w-[calc(100%-6rem)] flex-wrap items-center gap-x-4 gap-y-1.5 px-3.5 py-2.5 text-[12.5px] font-medium text-(--xray-muted)"
            :aria-label="t('xray.connections.legend.label')"
            @pointerdown.stop
            @wheel.stop
          >
            <li class="flex items-center gap-2">
              <span
                class="xray-icon"
                data-sample
                data-passes-on
                style="--xray-way: var(--xray-muted)"
                aria-hidden="true"
              />
              <span>
                <b class="font-semibold text-(--xray-text)">
                  {{ t("xray.connections.legend.passes_on") }}
                </b>
                {{ t("xray.connections.legend.passes_on_text") }}
              </span>
            </li>
            <li class="flex items-center gap-2">
              <span class="xray-lean" data-sample aria-hidden="true">13</span>
              <b class="font-semibold text-(--xray-text)">
                {{ t("xray.connections.floor.legend_lean") }}
              </b>
            </li>
            <li class="flex items-center gap-2">
              <span
                class="xray-icon"
                data-sample
                data-weak
                aria-hidden="true"
              />
              <b class="font-semibold text-(--xray-text)">
                {{ t("xray.connections.legend.weak") }}
              </b>
            </li>
            <li class="flex items-center gap-2">
              <span
                class="xray-icon"
                data-sample
                data-sleeps
                aria-hidden="true"
              />
              <b class="font-semibold text-(--xray-text)">
                {{ t("xray.connections.legend.sleeps") }}
              </b>
            </li>
          </ul>
        </div>

        <!-- What floats on the picture: it does not move along. -->
        <div
          ref="bar"
          class="pointer-events-none absolute top-4 right-4 left-4 flex flex-col gap-2"
        >
          <div class="relative">
            <nav
              class="xray-float pointer-events-auto absolute top-0 left-0 z-1 flex h-11 items-center gap-1.5 px-3.5 text-sm"
              :aria-label="t('xray.room.where')"
              @pointerdown.stop
              @wheel.stop
            >
              <RouterLink
                :to="wholeHome"
                class="flex items-center gap-1.5 rounded-md font-medium text-(--xray-muted) hover:text-(--xray-highlighted)"
              >
                <UIcon
                  name="i-mdi-home-outline"
                  class="size-4 text-(--xray-dimmed)"
                />
                {{ t("xray.whole_home") }}
              </RouterLink>
              <UIcon
                name="i-mdi-chevron-right"
                class="size-4 shrink-0 text-(--xray-dimmed)"
                aria-hidden="true"
              />
              <span
                class="truncate font-semibold text-(--xray-highlighted)"
                aria-current="page"
              >
                {{ floor.floor.name }}
              </span>
            </nav>
            <XrayBar
              lens="connections"
              :view="view"
              away="/xray"
              floating
              @choose="remember"
            />
          </div>

          <div
            class="xray-float xray-segments pointer-events-auto self-start overflow-x-auto"
            role="group"
            :aria-label="t('xray.connections.only.label')"
            data-xray-only
          >
            <button
              type="button"
              :aria-pressed="only === undefined"
              @click="only = undefined"
            >
              <UIcon name="i-mdi-layers-outline" class="size-4" />
              {{ t("xray.connections.only.all") }}
            </button>
            <button
              v-for="summary in floor.connections.protocols"
              :key="summary.protocol"
              type="button"
              :aria-pressed="only === summary.protocol"
              :data-way="summary.protocol"
              :data-xray-only="summary.protocol"
              @click="
                only = only === summary.protocol ? undefined : summary.protocol
              "
            >
              <UIcon
                :name="WAY_ICONS[summary.protocol]"
                class="size-4 text-(--xray-way)"
              />
              {{ protocolName(summary.protocol, t) }}
              <small>{{ summary.devices }}</small>
            </button>
          </div>
        </div>
      </div>

      <XrayConnectionsSide
        class="border-t border-default bg-default lg:w-85 lg:shrink-0 lg:overflow-y-auto lg:border-t-0 lg:border-l"
        :connections="floor.connections"
        :words="words"
      />
    </div>
  </div>
</template>
