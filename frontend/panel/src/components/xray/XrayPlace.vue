<script setup lang="ts">
/**
 * One automation or script under the What uses it lens: everything it
 * touches, room by room in the house, what starts it, what it checks and
 * how much it changes, the hubs all of that leans on, and beside it in
 * words. Or the same as a list. See `xray-place.ts`.
 *
 * It only shows. The only ways out are the devices and hubs under What uses
 * it, the scripts it calls, the place in Home Assistant, and its last run.
 *
 * Followed live, see `useXrayPlace`. Keyed by the place, so another one
 * starts from the start.
 */
import type { XrayReachRole } from "@spook/shared/websocket/xray-reach";
import {
  computed,
  nextTick,
  onBeforeUnmount,
  ref,
  shallowRef,
  useTemplateRef,
  watch,
} from "vue";
import { useRoute } from "vue-router";
import { FIT_MARGIN } from "../../composables/pan-zoom";
import { useStrings } from "../../composables/strings";
import { keptQuery } from "../../composables/xray-lens";
import { useFromRepair } from "../../composables/xray-from-repair";
import { useXrayPlace } from "../../composables/xray-place";
import { useReadablePane } from "../../composables/xray-readable";
import { useXrayView } from "../../composables/xray-view";
import { useHass } from "../../hass";
import { layoutHome, readHome, type DrawnArea } from "../../xray";
import { focusPath } from "../../xray-focus";
import { momentWords } from "../../xray-focus-words";
import { legendShares } from "../../xray-frame-row";
import { readPlace, tracePath, type PlaceHub } from "../../xray-place";
import { placeSizes } from "../../xray-place-layout";
import { headLine, ROLE_ICONS, roomSentence } from "../../xray-place-words";
import SpookGhost from "../SpookGhost.vue";
import XrayBar from "./XrayBar.vue";
import XrayCrumb from "./XrayCrumb.vue";
import XrayFromRepair from "./XrayFromRepair.vue";
import XrayFromRepairSide from "./XrayFromRepairSide.vue";
import XrayPicture from "./XrayPicture.vue";
import XrayPictureFrame from "./XrayPictureFrame.vue";
import XrayPlaceChips from "./XrayPlaceChips.vue";
import XrayPlaceHead from "./XrayPlaceHead.vue";
import XrayPlaceList from "./XrayPlaceList.vue";
import XrayPlaceSide from "./XrayPlaceSide.vue";
import XrayPlaceStrip from "./XrayPlaceStrip.vue";
import XrayPlaceTile from "./XrayPlaceTile.vue";
import XrayProblem from "./XrayProblem.vue";
import XrayReadFailed from "./XrayReadFailed.vue";

const props = defineProps<{ placeId: string }>();
const t = useStrings();
const hass = useHass();
const route = useRoute();
const { view: shown, remember } = useXrayView();
const { view, problem, retrying, retry } = useXrayPlace(props.placeId);
// Opened from a repair: which one, and what it says is gone.
const {
  repair: fromRepair,
  failed: fromRepairUnread,
  retrying: fromRepairRetrying,
  retry: fromRepairRetry,
} = useFromRepair();

const language = computed(() => hass.value.language || "en");
const reach = computed(() => view.value?.reach);

/** An entity by its own name, the way the device page shows it. */
const entityName = (entityId: string): string => {
  const state = hass.value.states[entityId];
  if (!state) {
    return entityId;
  }
  return (
    hass.value.formatEntityName(state, { type: "entity" }) ||
    String(state.attributes.friendly_name ?? entityId)
  );
};

const reading = computed(() =>
  reach.value && view.value
    ? readPlace(reach.value, view.value.overview, entityName)
    : undefined,
);
// Per part of the strip, how many of what the repair says is gone. By the
// ID as written, from what the place names that is gone, every kind: a
// gone entity can still have a state with a name of its own, and a gone
// device, area, floor or label has no row in the reading at all. An entity
// the repair lists that has a state again counts by its row until the
// repair looks again, as the side still lists it.
const goneBy = computed(() => {
  const gone = fromRepair.value?.gone;
  const kinds = fromRepair.value?.gone_kinds ?? {};
  if (!reach.value || !gone) {
    return undefined;
  }
  // By kind and ID, so an entity in both is counted once, in every role
  // either gives it: a gone script it watches and calls also does.
  const named = new Map<
    string,
    { kind: string; id: string; roles: Set<XrayReachRole> }
  >();
  const add = (kind: string, id: string, roles: XrayReachRole[]) => {
    const key = `${kind} ${id}`;
    const row = named.get(key) ?? { kind, id, roles: new Set() };
    roles.forEach((role) => row.roles.add(role));
    named.set(key, row);
  };
  for (const row of reach.value.gone_named) {
    add(row.kind, row.id, row.roles);
  }
  for (const row of reach.value.entities) {
    add("entity", row.entity_id, row.roles);
  }
  const counts: Partial<Record<XrayReachRole, number>> = {};
  for (const row of named.values()) {
    const id = row.id;
    if (!gone.includes(id)) {
      continue;
    }
    // The kind the repair says: `shed` gone as an area is not the label
    // `shed` gone as well. One that says none, like a gone trigger ID,
    // counts only an entity: its ID can be nothing else, like the script
    // an unknown action calls.
    const kind = kinds[id] ?? "entity";
    if (kind !== row.kind) {
      continue;
    }
    for (const role of row.roles) {
      counts[role] = (counts[role] ?? 0) + 1;
    }
  }
  return counts;
});
const home = computed(() =>
  view.value ? readHome(view.value.overview) : undefined,
);

const hubName = (hub: PlaceHub): string => hub.device?.name ?? hub.id;

// When it last ran, and where Home Assistant keeps that run: from its
// state, like Home Assistant's own lists. An automation's traces go by the
// `id` in its configuration, a script's by its key.
const state = computed(() => hass.value.states[props.placeId]);
const ran = computed((): string | null | undefined => {
  if (!state.value) {
    return undefined;
  }
  const at = state.value.attributes.last_triggered;
  return typeof at === "string" ? momentWords(at, hass.value) : null;
});
const lastRun = computed(() => {
  if (
    !reach.value ||
    typeof state.value?.attributes.last_triggered !== "string"
  ) {
    return undefined;
  }
  const id =
    reach.value.place.kind === "automation"
      ? (state.value.attributes.id as string | undefined)
      : view.value?.scriptKey;
  return tracePath(reach.value.place.kind, id);
});

const reaches = computed(() =>
  reading.value ? headLine(reading.value, t) : "",
);

// What a room says under its icons: what it does there, by name.
const sayOf = (area: DrawnArea): string | undefined => {
  const room = reading.value?.rooms.get(area.id);
  return room ? roomSentence(room, language.value, t) : undefined;
};
// How tall what each room says is drawn, measured by the picture.
const said = shallowRef<ReadonlyMap<string, number>>(new Map());

/**
 * The smallest text in the house is 12 pixels, the floors' rails, like on
 * every whole home: at rest, never smaller.
 */
const SMALLEST_TEXT = 12;
// The picture gets the height of its pane, less the frame under it: what
// it leans on, the legend, the zoom and More below. See `useReadablePane`.
const pane = useTemplateRef<HTMLElement>("pane");
const framed = useTemplateRef<InstanceType<typeof XrayPictureFrame>>("frame");
// The frame's own element: the picture gets the room above it.
const frame = computed(
  () => (framed.value?.$el as HTMLElement | undefined) ?? null,
);
const picture = useTemplateRef<InstanceType<typeof XrayPicture>>("picture");
const readable = useReadablePane(pane, frame, SMALLEST_TEXT);

// What shows across at rest: a picture wider than the pane rests at its
// start, its smallest text at 12 pixels, a margin on either side. Wider
// than that, Outside would be cut off: it goes under the house. Not
// measured yet, any width.
const restWidth = computed(() => {
  const { width } = readable.value;
  return width > 0
    ? (width - 2 * FIT_MARGIN) / (12 / SMALLEST_TEXT)
    : undefined;
});

// What is marked outside stands apart from the house, as in Rooms: a room
// it reaches there is lit like any other.
const layout = computed(() =>
  home.value && reading.value
    ? layoutHome(home.value, sayOf, placeSizes(reading.value, said.value), {
        outsideBeside: true,
        restWidth: restWidth.value,
      })
    : undefined,
);

/** Between the parts of the frame: its `gap-2`. */
const FRAME_GAP = 8;
/** What shares the bottom row of the frame with the legend. */
const FRAME_BUTTONS =
  "[data-xray-picture-more-below], [data-xray-picture-more-right], [data-xray-frame-zoom]";
// On a phone the legend shares the bottom row with More and the zoom only
// when it fits there whole; else it gets a line of its own above them.
// See `legendShares`. From sm up it wraps the way it always did.
const legend = useTemplateRef<HTMLElement>("legend");
const legendApart = ref(false);

/** The legend's width with every item on one line, whatever its row gives it. */
const legendOnOneLine = (list: HTMLElement): number => {
  // Out of the row for a moment, as wide as its words: put back before
  // anything is drawn.
  const { position, width } = list.style;
  list.style.position = "absolute";
  list.style.width = "max-content";
  const natural = list.offsetWidth;
  list.style.position = position;
  list.style.width = width;
  return natural;
};

const placeLegend = () => {
  const row = frame.value;
  const list = legend.value;
  if (!row || !list) {
    return;
  }

  const style = getComputedStyle(row);
  const padding =
    (Number.parseFloat(style.paddingLeft) || 0) +
    (Number.parseFloat(style.paddingRight) || 0);
  legendApart.value = !legendShares({
    row: row.clientWidth - padding,
    legend: legendOnOneLine(list),
    buttons: [...row.querySelectorAll<HTMLElement>(FRAME_BUTTONS)].map(
      (button) => button.offsetWidth,
    ),
    gap: FRAME_GAP,
  });
};

// Measured again when the frame gets wider or narrower, a More comes or
// goes, or the legend says something else.
let legendSizing: ResizeObserver | undefined;
watch(
  frame,
  (element) => {
    legendSizing?.disconnect();
    if (!element || typeof ResizeObserver === "undefined") {
      return;
    }

    legendSizing = new ResizeObserver(placeLegend);
    legendSizing.observe(element);
    placeLegend();
  },
  { flush: "post" },
);
watch(
  [
    () => picture.value?.belowCount,
    () => picture.value?.rightCount,
    fromRepair,
    language,
  ],
  placeLegend,
  { flush: "post" },
);
onBeforeUnmount(() => legendSizing?.disconnect());

// No room yet is a room of this page like the others: how many of its
// things this touches, faded when none.
const cornerShare = computed(() => {
  const room = reading.value?.rooms.get(null);
  return {
    text: t("xray.uses.place.share", {
      count: room?.devices.length ?? 0,
      of: room?.of ?? home.value?.noRoom.length ?? 0,
    }),
    faded: room === undefined,
  };
});

const wholeHome = computed(() => ({
  path: "/xray",
  query: keptQuery(route.query),
}));

/** A hub's own page under What uses it: If it went away. */
const toHub = (hub: PlaceHub) => ({
  path: focusPath(hub.id),
  query: { ...keptQuery(route.query), lens: "who_uses" },
});

const title = computed(() => reach.value?.place.name ?? props.placeId);

// On arrival the keyboard goes to the name of the place, or to the heading
// that says it is not there, unless it is somewhere on purpose already.
const page = useTemplateRef<HTMLElement>("page");
watch(
  () => (view.value ? (reach.value ? "shown" : "missing") : undefined),
  (now, before) => {
    if (!now || now === before) {
      return;
    }
    void nextTick(() => {
      const active = document.activeElement;
      if (active && active !== document.body && active.isConnected) {
        return;
      }
      page.value
        ?.querySelector<HTMLElement>("[data-xray-landing]")
        ?.focus({ preventScroll: true });
    });
  },
  { immediate: true, flush: "post" },
);
</script>

<template>
  <div
    ref="page"
    class="xray flex min-h-0 flex-1 flex-col"
    data-xray-page
    data-xray-place
    :data-off="reach?.place.off || undefined"
  >
    <!-- The page's own read failed: the way back to the repair stays. -->
    <template v-if="problem">
      <div v-if="fromRepair" class="px-4 pt-4 sm:px-6">
        <XrayFromRepair :repair="fromRepair" />
      </div>
      <div v-else-if="fromRepairUnread" class="px-4 pt-4 sm:px-6">
        <XrayReadFailed
          :text="t('xray.from_repair.failed')"
          :retrying="fromRepairRetrying"
          data-xray-from-repair-problem
          @retry="fromRepairRetry"
        />
      </div>
      <XrayProblem :problem="problem" :retrying="retrying" @retry="retry" />
    </template>

    <div
      v-else-if="!view"
      class="flex flex-1 flex-col items-center justify-center gap-4 px-6 py-16 text-center"
      role="status"
      data-xray-loading
    >
      <SpookGhost :light="!hass.themes.darkMode" mood="looking" :size="72" />
      <p class="text-sm text-muted">{{ t("xray.loading") }}</p>
    </div>

    <!-- Not there: one sentence, and the way back. Nothing else, but the
         repair it came from. -->
    <div
      v-else-if="!reach || !reading || !home || !layout"
      class="mx-auto flex max-w-110 flex-1 flex-col items-center justify-center gap-3 px-6 py-16 text-center"
      data-xray-missing
    >
      <!-- Gone since the repair led here: the way back to it stays. -->
      <XrayFromRepair v-if="fromRepair" :repair="fromRepair" class="mb-4" />
      <XrayReadFailed
        v-else-if="fromRepairUnread"
        class="mb-4 text-left"
        :text="t('xray.from_repair.failed')"
        :retrying="fromRepairRetrying"
        data-xray-from-repair-problem
        @retry="fromRepairRetry"
      />
      <SpookGhost :light="!hass.themes.darkMode" mood="shrug" :size="72" />
      <h2
        class="font-display text-lg font-bold text-highlighted outline-none"
        tabindex="-1"
        data-xray-landing
      >
        {{ t("xray.uses.place.not_found") }}
      </h2>
      <UButton
        :to="wholeHome"
        icon="i-mdi-arrow-left"
        color="neutral"
        variant="outline"
        :label="t('xray.no_room.back')"
        class="mt-2"
      />
    </div>

    <div
      v-else-if="shown === 'list'"
      class="flex min-h-0 flex-1 flex-col lg:flex-row"
    >
      <div
        class="xray-canvas xray-backdrop min-h-0 lg:min-w-0 lg:flex-1 lg:overflow-y-auto"
      >
        <div class="flex flex-col gap-5 p-4 sm:p-6">
          <h2 class="sr-only" tabindex="-1" data-xray-landing>{{ title }}</h2>
          <div class="flex flex-wrap items-center gap-3">
            <XrayCrumb
              class="xray-float min-h-11 self-start px-3.5 py-1.5 max-sm:py-0"
              :home="wholeHome"
              :steps="[{ name: title }]"
            />
            <XrayBar
              lens="who_uses"
              :view="shown"
              place
              class="grow"
              @choose="remember"
            />
          </div>
          <XrayFromRepair v-if="fromRepair" :repair="fromRepair" />
          <XrayReadFailed
            v-else-if="fromRepairUnread"
            :text="t('xray.from_repair.failed')"
            :retrying="fromRepairRetrying"
            data-xray-from-repair-problem
            @retry="fromRepairRetry"
          />
          <XrayPlaceHead
            class="lg:hidden"
            :place="reach.place"
            :ran="ran"
            :reaches="reaches"
          />
          <XrayPlaceStrip
            class="xray-float"
            :reading="reading"
            :gone="goneBy"
          />
          <XrayPlaceList
            :reading="reading"
            :overview="view.overview"
            :name="title"
            :entity-name="entityName"
            :said-elsewhere="fromRepair?.gone"
          />
        </div>
      </div>
      <XrayPlaceSide
        class="border-t border-default bg-default lg:w-85 lg:shrink-0 lg:overflow-y-auto lg:border-t-0 lg:border-l"
        :place="reach.place"
        :reading="reading"
        :hub-name="hubName"
        :last-run="lastRun"
      >
        <template #head>
          <XrayPlaceHead
            class="max-lg:hidden"
            :place="reach.place"
            :ran="ran"
            :reaches="reaches"
          />
          <XrayFromRepairSide
            v-if="fromRepair"
            :repair="fromRepair"
            class="lg:mt-6"
          />
        </template>
      </XrayPlaceSide>
    </div>

    <div v-else class="flex min-h-0 flex-1 flex-col lg:flex-row">
      <div
        ref="pane"
        class="relative flex min-h-[85dvh] shrink-0 flex-col lg:min-h-0 lg:min-w-0 lg:flex-1 lg:shrink"
      >
        <h2 class="sr-only" tabindex="-1" data-xray-landing>{{ title }}</h2>
        <XrayPicture
          ref="picture"
          class="min-w-0 flex-1"
          :home="home"
          v-model:said="said"
          :layout="layout"
          :heard-of="() => []"
          :corner-share="cornerShare"
          :readable="readable"
          :aria-label="t('xray.uses.place.canvas_label', { name: title })"
        >
          <template #top>
            <div
              class="pointer-events-none absolute top-4 right-4 left-4 flex flex-col items-start gap-3"
              data-xray-place-over
              data-xray-over
            >
              <XrayBar
                lens="who_uses"
                :view="shown"
                place
                floating
                class="self-stretch"
                @choose="remember"
              >
                <template #crumb>
                  <XrayCrumb
                    class="xray-float pointer-events-auto min-h-11 px-3.5 py-1.5 max-sm:py-0"
                    :home="wholeHome"
                    :steps="[{ name: title }]"
                  />
                </template>
              </XrayBar>
              <XrayFromRepair
                v-if="fromRepair"
                :repair="fromRepair"
                class="pointer-events-auto"
                @pointerdown.stop
                @wheel.stop
              />
              <XrayReadFailed
                v-else-if="fromRepairUnread"
                class="xray-float pointer-events-auto w-fit max-w-full px-3.5 py-2"
                :text="t('xray.from_repair.failed')"
                :retrying="fromRepairRetrying"
                data-xray-from-repair-problem
                @retry="fromRepairRetry"
                @pointerdown.stop
                @wheel.stop
              />
              <!-- On a phone it would leave no room for the house, and
                   below md the lens switch takes its place under the crumb:
                   the side under the picture shows it instead. -->
              <XrayPlaceStrip
                class="xray-float pointer-events-auto max-md:hidden"
                :reading="reading"
                :gone="goneBy"
                @pointerdown.stop
              />
            </div>
          </template>

          <template #tile="{ tile, floor, beyond }">
            <XrayPlaceTile
              :tile="tile"
              :floor="floor"
              :room="reading.rooms.get(tile.area.id)"
              :beyond="beyond"
            />
          </template>

          <template #corner>
            <XrayPlaceChips
              v-if="reading.rooms.get(null)"
              class="mt-3.5"
              :devices="reading.rooms.get(null)!.devices"
            />
            <!-- Nothing it touches there: not the squares of Rooms either. -->
            <span v-else aria-hidden="true" data-xray-place-corner-empty />
          </template>
        </XrayPicture>

        <!-- Under the picture, never on it: at the cut, nothing on a room. -->
        <XrayPictureFrame
          ref="frame"
          class="flex shrink-0 items-end gap-2 px-4 pt-2 pb-4 max-sm:flex-wrap max-sm:gap-y-1 max-sm:pb-3"
          data-xray-place-frame
          :picture="picture"
          :handlers="picture?.handlers"
          zoom="shrink-0 max-sm:order-4 max-sm:ml-auto"
        >
          <!--
            What wraps, and the zoom beside it: never a line of its own. On a
            phone too: a row to scroll sideways cut a hub at the edge. There
            the frame lays it all out itself, in rows: the hubs first, then
            More and the zoom along the bottom. The legend shares that row
            when it fits there whole, else it gets a line of its own above
            it, see `legendApart`. Close together, so the picture keeps the
            room for a second floor. The hubs are written twice, each copy
            hidden where the other shows: Tab goes in the order the eye
            reads, on a phone and from sm up.
          -->
          <div
            class="flex min-w-0 flex-1 flex-wrap items-start gap-2 max-sm:contents"
          >
            <nav
              v-if="reading.hubs.length > 0"
              class="xray-float flex min-w-0 flex-wrap items-center gap-2 px-3.5 py-2 text-[13px] whitespace-nowrap max-sm:order-1 max-sm:basis-full max-sm:py-1 sm:hidden max-sm:whitespace-normal"
              :aria-label="t('xray.uses.place.leans_on')"
              data-xray-place-leans
            >
              <span class="font-semibold text-(--xray-text)">
                {{ t("xray.uses.place.leans_on") }}
              </span>
              <RouterLink
                v-for="hub in reading.hubs"
                :key="hub.id"
                :to="toHub(hub)"
                class="flex items-center gap-1.5 rounded-full border border-(--xray-border-2) px-2.5 py-0.5 font-medium text-(--xray-text) hover:border-(--xray-primary) max-sm:max-w-full max-sm:wrap-anywhere"
              >
                {{ hubName(hub) }}
                <span class="font-semibold">{{ hub.devices }}</span>
              </RouterLink>
            </nav>
            <UButton
              v-if="(picture?.belowCount ?? 0) > 0"
              class="xray-float shrink-0 max-sm:order-3"
              icon="i-mdi-chevron-down"
              color="neutral"
              variant="ghost"
              data-xray-picture-more-below
              @click="picture?.showNext()"
            >
              {{
                t("xray.uses.hub.more_below", {
                  count: picture?.belowCount ?? 0,
                })
              }}
            </UButton>
            <UButton
              v-if="(picture?.rightCount ?? 0) > 0"
              class="xray-float shrink-0 max-sm:order-3"
              icon="i-mdi-chevron-right"
              color="neutral"
              variant="ghost"
              data-xray-picture-more-right
              @click="picture?.showRight()"
            >
              {{
                t("xray.uses.place.more_right", {
                  count: picture?.rightCount ?? 0,
                })
              }}
            </UButton>
            <nav
              v-if="reading.hubs.length > 0"
              class="xray-float flex min-w-0 flex-wrap items-center gap-2 px-3.5 py-2 text-[13px] whitespace-nowrap max-sm:py-1 max-sm:hidden max-sm:whitespace-normal"
              :aria-label="t('xray.uses.place.leans_on')"
              data-xray-place-leans
            >
              <span class="font-semibold text-(--xray-text)">
                {{ t("xray.uses.place.leans_on") }}
              </span>
              <RouterLink
                v-for="hub in reading.hubs"
                :key="hub.id"
                :to="toHub(hub)"
                class="flex items-center gap-1.5 rounded-full border border-(--xray-border-2) px-2.5 py-0.5 font-medium text-(--xray-text) hover:border-(--xray-primary) max-sm:max-w-full max-sm:wrap-anywhere"
              >
                {{ hubName(hub) }}
                <span class="font-semibold">{{ hub.devices }}</span>
              </RouterLink>
            </nav>
            <ul
              ref="legend"
              class="xray-float flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1.5 px-3.5 py-2.5 text-[13px] font-medium whitespace-nowrap text-(--xray-muted) max-sm:whitespace-normal max-sm:gap-x-2.5 max-sm:gap-y-1 max-sm:px-2.5 max-sm:py-2 max-sm:text-xs"
              :class="
                legendApart
                  ? 'max-sm:order-2 max-sm:basis-full'
                  : 'max-sm:order-3'
              "
              :aria-label="t('xray.uses.place.legend_label')"
              data-xray-place-legend
            >
              <li
                v-for="role in ['starts', 'checks', 'does'] as const"
                :key="role"
                class="flex items-center gap-2"
              >
                <span
                  class="xray-place-mark"
                  :data-role="role"
                  aria-hidden="true"
                >
                  <UIcon :name="ROLE_ICONS[role]" class="size-2.5" />
                </span>
                {{ t(`xray.uses.place.legend_roles.${role}`) }}
              </li>
              <li class="flex items-center gap-2">
                <span
                  class="xray-place-chip size-4! rounded-[5px]!"
                  data-stepped
                  aria-hidden="true"
                />
                {{ t("xray.uses.place.stepped") }}
              </li>
              <li v-if="fromRepair" class="flex items-center gap-2">
                <span class="xray-gone-mark" aria-hidden="true">
                  <UIcon name="i-mdi-link-variant-off" class="size-3.5" />
                </span>
                {{ t("xray.from_repair.legend_gone") }}
              </li>
              <li class="flex items-center gap-2">
                <b class="font-semibold text-(--xray-text)">
                  {{ t("xray.uses.place.faded") }}
                </b>
                <span class="max-sm:hidden" data-xray-legend-text>{{
                  ` ${t("xray.uses.place.faded_text")}`
                }}</span>
              </li>
            </ul>
          </div>
        </XrayPictureFrame>
      </div>

      <XrayPlaceSide
        class="border-t border-default bg-default lg:w-85 lg:shrink-0 lg:overflow-y-auto lg:border-t-0 lg:border-l"
        :place="reach.place"
        :reading="reading"
        :hub-name="hubName"
        :last-run="lastRun"
        :entity-name="entityName"
        :said-elsewhere="fromRepair?.gone"
      >
        <template #head>
          <XrayPlaceHead :place="reach.place" :ran="ran" :reaches="reaches" />
          <XrayPlaceStrip
            class="xray-float mt-4 md:hidden"
            :reading="reading"
            :gone="goneBy"
            data-xray-place-side-strip
          />
          <XrayFromRepairSide
            v-if="fromRepair"
            :repair="fromRepair"
            class="mt-6"
          />
        </template>
      </XrayPlaceSide>
    </div>
  </div>
</template>
