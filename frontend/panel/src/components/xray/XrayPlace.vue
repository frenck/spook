<script setup lang="ts">
/**
 * One automation or script under the Who uses it lens: everything it
 * touches, room by room in the house, what starts it, what it checks and
 * how much it changes, the hubs all of that leans on, and beside it in
 * words. Or the same as a list. See `xray-place.ts`.
 *
 * It only shows. The only ways out are the devices and hubs under Who uses
 * it, the scripts it calls, the place in Home Assistant, and its last run.
 *
 * Followed live, see `useXrayPlace`. Keyed by the place, so another one
 * starts from the start.
 */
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
import { useStrings } from "../../composables/strings";
import { keptQuery } from "../../composables/xray-lens";
import { useXrayPlace } from "../../composables/xray-place";
import { useXrayView } from "../../composables/xray-view";
import { useHass } from "../../hass";
import { layoutHome, readHome, type DrawnArea } from "../../xray";
import { focusPath } from "../../xray-focus";
import { momentWords } from "../../xray-focus-words";
import { readPlace, tracePath, type PlaceHub } from "../../xray-place";
import { placeSizes } from "../../xray-place-layout";
import { headLine, ROLE_ICONS, roomSentence } from "../../xray-place-words";
import SpookGhost from "../SpookGhost.vue";
import XrayBar from "./XrayBar.vue";
import XrayPicture from "./XrayPicture.vue";
import XrayPlaceChips from "./XrayPlaceChips.vue";
import XrayPlaceHead from "./XrayPlaceHead.vue";
import XrayPlaceList from "./XrayPlaceList.vue";
import XrayPlaceSide from "./XrayPlaceSide.vue";
import XrayPlaceStrip from "./XrayPlaceStrip.vue";
import XrayPlaceTile from "./XrayPlaceTile.vue";
import XrayProblem from "./XrayProblem.vue";

const props = defineProps<{ placeId: string }>();
const t = useStrings();
const hass = useHass();
const route = useRoute();
const { view: shown, remember } = useXrayView();
const { view, problem, retrying, retry } = useXrayPlace(props.placeId);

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
const layout = computed(() =>
  home.value && reading.value
    ? layoutHome(home.value, sayOf, placeSizes(reading.value, said.value))
    : undefined,
);

/** The smallest text in the house, so it reads at 12 on the screen at rest. */
const SMALLEST_TEXT = 13;
/** Some air between what floats over the picture and the first room. */
const UNDER_THE_TOP = 14;

// The picture gets the height of its pane, less the frame under it: what
// it leans on, the legend, the zoom and More below. Nothing of that lies on
// a room. It opens under what floats over its top, as tall as that is
// drawn: on a narrow screen it stacks.
const pane = useTemplateRef<HTMLElement>("pane");
const frame = useTemplateRef<HTMLElement>("frame");
const picture = useTemplateRef<InstanceType<typeof XrayPicture>>("picture");
const pictureRoom = ref(0);
const pictureWidth = ref(0);
const pictureTop = ref(150);
const measurePane = () => {
  const box = pane.value;
  if (!box) {
    return;
  }
  pictureWidth.value = box.clientWidth;
  pictureRoom.value = Math.max(
    0,
    box.clientHeight - (frame.value?.offsetHeight ?? 0),
  );
  const top = box.getBoundingClientRect().top;
  const floating = [
    ...box.querySelectorAll<HTMLElement>("[data-xray-place-over]"),
  ];
  const lowest = Math.max(
    0,
    ...floating.map((element) => element.getBoundingClientRect().bottom - top),
  );
  if (lowest > 0) {
    pictureTop.value = Math.round(lowest + UNDER_THE_TOP);
  }
};
let paneSizing: ResizeObserver | undefined;
watch(
  pane,
  (element) => {
    paneSizing?.disconnect();
    if (!element || typeof ResizeObserver === "undefined") {
      return;
    }
    paneSizing = new ResizeObserver(measurePane);
    paneSizing.observe(element);
    if (frame.value) {
      paneSizing.observe(frame.value);
    }
    for (const floating of element.querySelectorAll<HTMLElement>(
      "[data-xray-place-over]",
    )) {
      paneSizing.observe(floating);
    }
    measurePane();
  },
  { flush: "post" },
);
onBeforeUnmount(() => paneSizing?.disconnect());

const readable = computed(() => ({
  top: pictureTop.value,
  room: pictureRoom.value,
  width: pictureWidth.value,
  smallestText: SMALLEST_TEXT,
}));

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

/** A hub's own page under Who uses it: If it went away. */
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
    <XrayProblem
      v-if="problem"
      :problem="problem"
      :retrying="retrying"
      @retry="retry"
    />

    <div
      v-else-if="!view"
      class="flex flex-1 flex-col items-center justify-center gap-4 px-6 py-16 text-center"
      role="status"
      data-xray-loading
    >
      <SpookGhost :light="!hass.themes.darkMode" mood="looking" :size="72" />
      <p class="text-sm text-muted">{{ t("xray.loading") }}</p>
    </div>

    <!-- Not there: one sentence, and the way back. Nothing else. -->
    <div
      v-else-if="!reach || !reading || !home || !layout"
      class="mx-auto flex max-w-110 flex-1 flex-col items-center justify-center gap-3 px-6 py-16 text-center"
      data-xray-missing
    >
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
            <nav
              class="xray-float flex h-11 max-w-full items-center self-start px-3.5 text-sm"
              :aria-label="t('xray.room.where')"
            >
              <ol class="flex min-w-0 items-center gap-1.5">
                <li class="flex shrink-0 items-center">
                  <RouterLink
                    :to="wholeHome"
                    class="flex items-center gap-1.5 rounded-md font-medium text-(--xray-muted) hover:text-(--xray-highlighted)"
                  >
                    <UIcon
                      name="i-mdi-home-outline"
                      class="size-4 text-(--xray-dimmed)"
                    />
                    <span class="max-sm:sr-only">{{
                      t("xray.whole_home")
                    }}</span>
                  </RouterLink>
                </li>
                <li class="flex min-w-0 items-center gap-1.5">
                  <UIcon
                    name="i-mdi-chevron-right"
                    class="size-4 shrink-0 text-(--xray-dimmed)"
                    aria-hidden="true"
                  />
                  <span
                    class="truncate font-semibold text-(--xray-highlighted)"
                    aria-current="page"
                  >
                    {{ title }}
                  </span>
                </li>
              </ol>
            </nav>
            <XrayBar
              lens="who_uses"
              :view="shown"
              place
              class="grow"
              @choose="remember"
            />
          </div>
          <XrayPlaceHead
            class="lg:hidden"
            :place="reach.place"
            :ran="ran"
            :reaches="reaches"
          />
          <XrayPlaceStrip class="xray-float" :reading="reading" />
          <XrayPlaceList
            :reading="reading"
            :overview="view.overview"
            :name="title"
            :entity-name="entityName"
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
        </template>
      </XrayPlaceSide>
    </div>

    <div v-else class="flex min-h-0 flex-1 flex-col lg:flex-row">
      <div
        ref="pane"
        class="relative flex h-[85dvh] shrink-0 flex-col lg:h-auto lg:min-w-0 lg:flex-1 lg:shrink"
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
              class="pointer-events-none absolute top-4 left-4 flex max-w-[calc(100%-2rem)] flex-col items-start gap-3"
              data-xray-place-over
            >
              <nav
                class="xray-float pointer-events-auto flex h-11 max-w-full items-center px-3.5 text-sm"
                :aria-label="t('xray.room.where')"
              >
                <ol class="flex min-w-0 items-center gap-1.5">
                  <li class="flex shrink-0 items-center">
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
                  </li>
                  <li class="flex min-w-0 items-center gap-1.5">
                    <UIcon
                      name="i-mdi-chevron-right"
                      class="size-4 shrink-0 text-(--xray-dimmed)"
                      aria-hidden="true"
                    />
                    <span
                      class="truncate font-semibold text-(--xray-highlighted)"
                      aria-current="page"
                    >
                      {{ title }}
                    </span>
                  </li>
                </ol>
              </nav>
              <!-- On a phone it would leave no room for the house, and
                   below md the lens switch takes its place under the crumb:
                   the side under the picture shows it instead. -->
              <XrayPlaceStrip
                class="xray-float pointer-events-auto max-md:hidden"
                :reading="reading"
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
        <div
          ref="frame"
          class="flex shrink-0 items-end gap-2 overflow-x-auto px-4 pt-2 pb-4"
          data-xray-place-frame
        >
          <!-- What wraps, and the zoom beside it: never a line of its own. -->
          <div
            class="flex shrink-0 items-start gap-2 sm:min-w-0 sm:flex-1 sm:shrink sm:flex-wrap"
          >
            <UButton
              v-if="(picture?.belowCount ?? 0) > 0"
              class="xray-float shrink-0"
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
              class="xray-float shrink-0"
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
              class="xray-float flex shrink-0 items-center sm:min-w-0 sm:shrink gap-2 px-3.5 py-2 text-[13px] whitespace-nowrap sm:flex-wrap"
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
                class="flex items-center gap-1.5 rounded-full border border-(--xray-border-2) px-2.5 py-0.5 font-medium text-(--xray-text) hover:border-(--xray-primary)"
              >
                {{ hubName(hub) }}
                <span class="font-semibold">{{ hub.devices }}</span>
              </RouterLink>
            </nav>
            <ul
              class="xray-float flex shrink-0 items-center sm:min-w-0 sm:shrink gap-x-4 gap-y-1.5 px-3.5 py-2.5 text-[13px] font-medium whitespace-nowrap text-(--xray-muted) sm:flex-wrap"
              :aria-label="t('xray.uses.place.legend_label')"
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
              <li class="flex items-center gap-2">
                <b class="font-semibold text-(--xray-text)">
                  {{ t("xray.uses.place.faded") }}
                </b>
                {{ t("xray.uses.place.faded_text") }}
              </li>
            </ul>
          </div>
          <div class="xray-float flex shrink-0 p-1">
            <UButton
              icon="i-mdi-plus"
              color="neutral"
              variant="ghost"
              :aria-label="t('xray.picture.zoom_in')"
              :disabled="!picture?.canZoomIn"
              @click="picture?.zoomIn()"
            />
            <UButton
              icon="i-mdi-minus"
              color="neutral"
              variant="ghost"
              :aria-label="t('xray.picture.zoom_out')"
              :disabled="!picture?.canZoomOut"
              @click="picture?.zoomOut()"
            />
            <UButton
              icon="i-mdi-fit-to-screen-outline"
              color="neutral"
              variant="ghost"
              :aria-label="t('xray.picture.fit')"
              @click="picture?.fit()"
            />
          </div>
        </div>

        <XrayBar
          lens="who_uses"
          :view="shown"
          place
          floating
          class="pointer-events-none absolute top-4 right-4 left-4"
          data-xray-place-over
          @choose="remember"
        />
      </div>

      <XrayPlaceSide
        class="border-t border-default bg-default lg:w-85 lg:shrink-0 lg:overflow-y-auto lg:border-t-0 lg:border-l"
        :place="reach.place"
        :reading="reading"
        :hub-name="hubName"
        :last-run="lastRun"
        :entity-name="entityName"
      >
        <template #head>
          <XrayPlaceHead :place="reach.place" :ran="ran" :reaches="reaches" />
          <XrayPlaceStrip
            class="xray-float mt-4 md:hidden"
            :reading="reading"
            data-xray-place-side-strip
          />
        </template>
      </XrayPlaceSide>
    </div>
  </div>
</template>
