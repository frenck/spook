<script setup lang="ts">
/**
 * The Connections lens on the whole home: how each device reaches Home
 * Assistant. The same house as Rooms, an icon per device in a run per
 * network, and the backbone of each network over it: the ways in of the
 * devices that pass others on. Not every link: that would be a knot.
 *
 * Opens readable, from the top: no text under 12 pixels at rest. The
 * house reads down, like Problems', and what does not fit is a pan away:
 * More below and More to the right say how much. A line never runs
 * through the words on a card, see `placeConnections`. The legend and the
 * zoom sit in a frame under the house, never on a room.
 *
 * The connections are asked for here, and only here: Rooms never pays for
 * them. Worked out by the backend and followed live, see
 * `composables/xray-connections.ts`.
 */
import type { XrayOverview } from "@spook/shared/websocket/xray-overview";
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  useTemplateRef,
  watch,
} from "vue";
import { useRoute, useRouter } from "vue-router";
import { useNow } from "../../composables/now";
import { useStrings } from "../../composables/strings";
import { useReadablePane } from "../../composables/xray-readable";
import { useXrayConnections } from "../../composables/xray-connections";
import type { XrayView } from "../../composables/xray-view";
import { useHass } from "../../hass";
import { type DrawnArea, type Home } from "../../xray";
import { deviceIcon } from "../../xray-area-icons";
import {
  MESH_NETWORK_ICON,
  THREAD_BORDER_ROUTER_ICON,
} from "../../spook-icons";
import {
  isWeak,
  nodeOn,
  type ConnectionNode,
  type Protocol,
} from "../../xray-connections";
import { connectionsFromAnswer } from "../../xray-connections-answer";
import { WAY_ICONS } from "../../xray-connections-icons";
import {
  connectionSizes,
  placeConnections,
  type PlacedBackbone,
} from "../../xray-connections-layout";
import { oldestWords, protocolName } from "../../xray-connections-words";
import { layoutLook } from "../../xray-look-layout";
import SpookGhost from "../SpookGhost.vue";
import XrayBar from "./XrayBar.vue";
import XrayConnectionsList from "./XrayConnectionsList.vue";
import XrayConnectionsSide from "./XrayConnectionsSide.vue";
import XrayConnectionsTile from "./XrayConnectionsTile.vue";
import XrayPicture from "./XrayPicture.vue";
import XrayPictureFrame from "./XrayPictureFrame.vue";
import XrayProblem from "./XrayProblem.vue";

const props = defineProps<{
  home: Home;
  overview: XrayOverview;
  view: XrayView;
}>();
const emit = defineEmits<{ choose: [view: XrayView] }>();

const t = useStrings();
const hass = useHass();
const now = useNow();
const route = useRoute();
const router = useRouter();
const {
  connections: answer,
  problem,
  retrying,
  retry,
} = useXrayConnections({ kind: "home" });

const language = computed(() => hass.value.language || "en");

const connections = computed(() =>
  answer.value
    ? connectionsFromAnswer(answer.value, props.home, props.overview)
    : undefined,
);

/** The smallest text in the house is 12 pixels: at rest, never smaller. */
const SMALLEST_TEXT = 12;
// As wide as the pane, so it reads down, never across. Until the pane is
// measured, about a desktop's.
const FIRST_WIDTH = 1000;

const pane = useTemplateRef<HTMLElement>("pane");
const framed = useTemplateRef<InstanceType<typeof XrayPictureFrame>>("frame");
// The frame's own element: the picture gets the room above it.
const frame = computed(
  () => (framed.value?.$el as HTMLElement | undefined) ?? null,
);
const drawn = useTemplateRef<InstanceType<typeof XrayPicture>>("drawn");
const readable = useReadablePane(pane, frame, SMALLEST_TEXT);

// A room with devices gets the width for its runs of icons, an empty one
// less. The tiles say nothing under their icons: what needs a look is in
// the list.
const hasDevices = (area: DrawnArea) => area.devices.length > 0;
const layout = computed(() =>
  connections.value
    ? layoutLook(
        props.home,
        connectionSizes(connections.value, props.home.noRoom),
        readable.value.width || FIRST_WIDTH,
        hasDevices,
      )
    : undefined,
);

// Nothing stands beside a house that reads down: the box of nodes without
// a device goes under it.
const picture = computed(() =>
  layout.value && connections.value
    ? placeConnections(layout.value, connections.value, props.home.noRoom, {
        under: true,
      })
    : undefined,
);

/** A border router of Thread by its own icon, any other node by its network's. */
const nodeIcon = (node: ConnectionNode) =>
  node.home && node.protocol === "thread"
    ? THREAD_BORDER_ROUTER_ICON
    : WAY_ICONS[node.protocol];

// The house as large as what the lens draws on it: the box of nodes
// without a device stands beside it.
const sized = computed(() =>
  layout.value && picture.value
    ? {
        ...layout.value,
        width: picture.value.width,
        height: picture.value.height,
        corner: picture.value.corner,
      }
    : undefined,
);

/**
 * The networks to pick: those with a device. One that only has a source I
 * could not read has nothing to show, and says so under what I cannot see.
 */
const networks = computed(
  () =>
    connections.value?.protocols.filter((summary) => summary.devices > 0) ?? [],
);

/**
 * One network on its own, or all of them: in the address, so a link or a
 * reload shows the same. With `weak=1`, only its weak links step forward.
 * Both names are forever: links to them are out there.
 */
const only = computed(
  () =>
    networks.value.find((summary) => summary.protocol === route.query.network)
      ?.protocol,
);
const weakOnly = computed(
  () =>
    only.value !== undefined &&
    route.query.weak === "1" &&
    networks.value.some(
      (summary) => summary.protocol === only.value && summary.weak > 0,
    ) &&
    // A device is counted by the network it is drawn on, a weak link by
    // the network it runs over: without a link of its own, nothing to show.
    (connections.value?.weak.some((way) => way.protocol === only.value) ??
      false),
);

/**
 * The address for one network, or all of them. With the view it is seen
 * in: a lens switched to keeps none in the address, and a link to the weak
 * ones of a network opened elsewhere would come up as the list.
 */
const pickedQuery = (network: Protocol | undefined, weak = false) => ({
  ...route.query,
  view: props.view,
  network,
  weak: weak ? "1" : undefined,
});

// A person's pick is a step of its own: Back goes to what was shown before.
const pick = (network: Protocol | undefined, weak = false) => {
  void router.push({ query: pickedQuery(network, weak) });
};

// A network that went is no network to show on its own: all again, and
// the address says so, in place, as nobody picked it. A read that failed
// says nothing of what went: the choice stays.
watch(connections, (now) => {
  if (now !== undefined && route.query.network && only.value === undefined) {
    void router.replace({ query: pickedQuery(undefined) });
  }
});

// A network whose last device went takes its chip along. Had that chip
// the focus, All holds it now: never lost to the page.
const chips = useTemplateRef<HTMLElement>("chips");
watch(
  () => networks.value.map((summary) => summary.protocol).join(),
  async () => {
    // Before the chips are drawn again: the one going still has the focus.
    const chip = document.activeElement?.closest<HTMLElement>(
      "[data-xray-only]:not([role=group])",
    );
    if (!chip || !chips.value?.contains(chip)) {
      return;
    }
    await nextTick();
    if (!chip.isConnected) {
      chips.value?.querySelector<HTMLElement>("[data-xray-only-all]")?.focus();
    }
  },
);

// Escape leaves the weak links, like Back to all networks.
const onKeydown = (event: KeyboardEvent) => {
  if (event.key === "Escape" && weakOnly.value && !event.defaultPrevented) {
    pick(undefined);
  }
};
onMounted(() => document.addEventListener("keydown", onKeydown));
onBeforeUnmount(() => document.removeEventListener("keydown", onKeydown));

const faded = (way: string) =>
  only.value !== undefined && way !== only.value ? true : undefined;

/**
 * The room pointed at, or that has the focus: its lines step forward, on
 * top of the rest, and the others step back. On the walls and in the gaps
 * lines run side by side: this is how one is followed. The pointer and the
 * focus each keep their own room: one leaving does not drop the other.
 * By id, read in the home as it is now: a device that moved since is no
 * longer the room's, and a room that is gone follows nothing. Not every
 * browser says the focus or the pointer left a tile that is taken away.
 */
const pointed = ref<string>();
const focused = ref<string>();
const roomNow = (id: string | undefined) =>
  id === undefined
    ? undefined
    : layout.value?.tiles.find((tile) => tile.area.id === id)?.area;
const followed = computed(() => {
  const area = roomNow(pointed.value) ?? roomNow(focused.value);
  return area ? new Set(area.devices.map((device) => device.id)) : undefined;
});
const steppedBack = (line: PlacedBackbone) =>
  faded(line.backbone.protocol) ||
  // The weak links of the network picked: only those step forward, and
  // a room followed takes none of them away.
  (weakOnly.value && !isWeak(line.backbone.strength)) ||
  (!weakOnly.value &&
    followed.value !== undefined &&
    !followed.value.has(line.backbone.from) &&
    !(line.backbone.to !== undefined && followed.value.has(line.backbone.to)));
// With the weak links of a network: the rest of that network goes grey,
// still in view. Other networks step back as they do for its chip.
const weakRest = (line: PlacedBackbone) =>
  weakOnly.value &&
  line.backbone.protocol === only.value &&
  !isWeak(line.backbone.strength);
// Drawn last, so on top: what is followed, or the network picked.
const lines = computed(() =>
  picture.value
    ? [
        ...picture.value.lines.filter((line) => steppedBack(line)),
        ...picture.value.lines.filter((line) => !steppedBack(line)),
      ]
    : [],
);
// A node stays where a line of the chosen network ends at it.
const nodeFaded = (node: ConnectionNode) =>
  only.value !== undefined &&
  !nodeOn(node, connections.value?.backbones ?? [], only.value)
    ? true
    : undefined;

const oldest = computed(() =>
  connections.value?.oldest
    ? oldestWords(connections.value.oldest, language.value, now.value, t)
    : undefined,
);

const WIDTH = { strong: 2.24, medium: 1.28, weak: 1.76, none: 1.76 };
const widthOf = (strength: string | null) =>
  WIDTH[(strength ?? "medium") as keyof typeof WIDTH] ?? 1.28;
const DASH: Partial<Record<string, string>> = { weak: "0.1 6", none: "7 6" };
const dashOf = (strength: string | null, probably: boolean) =>
  DASH[strength ?? ""] ?? (probably ? "6 5" : undefined);
</script>

<template>
  <div v-if="problem" class="flex min-h-0 flex-1 flex-col overflow-y-auto">
    <!-- Rooms needs no connections: the way there stays. -->
    <XrayBar
      lens="connections"
      :view="view"
      class="px-3 pt-4 sm:px-8"
      @choose="emit('choose', $event)"
    />
    <XrayProblem :problem="problem" :retrying="retrying" @retry="retry" />
  </div>

  <div
    v-else-if="!connections || !layout || !picture"
    class="flex flex-1 flex-col items-center justify-center gap-4 px-6 py-16 text-center"
    role="status"
    data-xray-loading
  >
    <SpookGhost :light="!hass.themes.darkMode" mood="looking" :size="72" />
    <p class="text-sm text-muted">{{ t("xray.loading") }}</p>
  </div>

  <div
    v-else-if="connections.nothing && connections.protocols.length === 0"
    class="flex min-h-0 flex-1 flex-col overflow-y-auto"
    data-xray-connections-empty
  >
    <XrayBar
      lens="connections"
      :view="view"
      class="px-3 pt-4 sm:px-8"
      @choose="emit('choose', $event)"
    />
    <div
      class="mx-auto flex max-w-110 flex-1 flex-col items-center justify-center gap-3 px-6 py-16 text-center"
    >
      <SpookGhost :light="!hass.themes.darkMode" mood="shrug" :size="72" />
      <h2 class="font-display text-lg font-bold text-highlighted">
        {{ t("xray.connections.empty.title") }}
      </h2>
      <p class="text-sm text-muted">{{ t("xray.connections.empty.text") }}</p>
      <UButton
        :to="{ query: { view } }"
        color="neutral"
        variant="outline"
        icon="i-mdi-floor-plan"
        :label="t('xray.connections.empty.rooms')"
      />
    </div>
  </div>

  <div
    v-else-if="view === 'list'"
    class="min-h-0 flex-1 overflow-y-auto"
    data-xray-connections
  >
    <XrayConnectionsList :connections="connections">
      <template #bar>
        <XrayBar
          lens="connections"
          :view="view"
          @choose="emit('choose', $event)"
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
      ref="pane"
      class="relative flex min-h-[85dvh] shrink-0 flex-col lg:min-h-0 lg:min-w-0 lg:flex-1 lg:shrink"
    >
      <XrayPicture
        lens="connections"
        ref="drawn"
        class="min-w-0 flex-1"
        :home="home"
        :layout="sized ?? layout"
        :heard-of="() => []"
        :readable="readable"
        :more="picture.nodes ? [picture.nodes.box] : undefined"
      >
        <template #top>
          <!-- One column, so the rows under the bar move down when it wraps on a phone. -->
          <div
            class="pointer-events-none absolute top-4 right-4 left-4 flex flex-col gap-2"
            data-xray-over
          >
            <XrayBar
              lens="connections"
              :view="view"
              floating
              @choose="emit('choose', $event)"
            >
              <!-- The root needs no crumb, as in Rooms: only a screen reader hears it. -->
              <template #crumb>
                <h2 class="sr-only" data-xray-whole-home>
                  {{ t("xray.whole_home") }}
                </h2>
              </template>
            </XrayBar>

            <!-- The second row: one network at a time, and how old the oldest reading is. -->
            <div class="flex flex-wrap items-start justify-between gap-2">
              <div
                class="xray-float xray-segments pointer-events-auto max-w-full flex-wrap"
                role="group"
                ref="chips"
                :aria-label="t('xray.connections.only.label')"
                data-xray-only
                @pointerdown.stop
                @wheel.stop
              >
                <button
                  type="button"
                  :aria-pressed="only === undefined"
                  data-xray-only-all
                  @click="pick(undefined)"
                >
                  <UIcon name="i-mdi-layers-outline" class="size-4" />
                  {{ t("xray.connections.only.all") }}
                </button>
                <button
                  v-for="summary in networks"
                  :key="summary.protocol"
                  type="button"
                  :aria-pressed="only === summary.protocol"
                  :data-way="summary.protocol"
                  :data-xray-only="summary.protocol"
                  @click="
                    pick(
                      only === summary.protocol ? undefined : summary.protocol,
                    )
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
              <p
                v-if="oldest"
                class="xray-float pointer-events-auto flex h-11 items-center gap-2 px-3.5 text-[12.5px] font-medium whitespace-nowrap text-(--xray-muted)"
                data-xray-oldest
              >
                <UIcon name="i-mdi-clock-outline" class="size-4 shrink-0" />
                {{ oldest }}
              </p>
            </div>
          </div>
        </template>

        <template #tile="{ tile, floor }">
          <XrayConnectionsTile
            :tile="tile"
            :floor="floor"
            :connections="connections"
            @pointerenter="pointed = tile.area.id"
            @pointerleave="pointed = undefined"
            @focusin="focused = tile.area.id"
            @focusout="focused = undefined"
          />
        </template>

        <template #corner>
          <span class="flex-1" aria-hidden="true" />
        </template>

        <template #world>
          <svg
            class="pointer-events-none absolute inset-0 overflow-visible"
            :width="picture.width"
            :height="picture.height"
            aria-hidden="true"
            data-xray-backbone
          >
            <g
              v-for="line in lines"
              :key="line.backbone.key"
              :data-way="line.backbone.protocol"
              :opacity="steppedBack(line) && !weakRest(line) ? 0.16 : undefined"
              :data-stepped-back="steppedBack(line) || undefined"
              :data-weak-rest="weakRest(line) || undefined"
            >
              <path
                class="xray-backbone-halo"
                :d="line.d"
                :stroke-width="widthOf(line.backbone.strength) + 3.5"
              />
              <path
                class="xray-backbone"
                :d="line.d"
                :data-strength="line.backbone.strength ?? 'unknown'"
                :stroke-width="widthOf(line.backbone.strength)"
                :stroke-dasharray="
                  dashOf(line.backbone.strength, line.backbone.probably)
                "
              />
            </g>
          </svg>

          <span
            v-for="mark in picture.marks"
            :key="mark.key"
            class="xray-run"
            :style="{
              left: `${mark.x}px`,
              top: `${mark.y}px`,
              opacity: faded(mark.way) ? 0.3 : undefined,
            }"
            :data-way="mark.way"
            aria-hidden="true"
          >
            <UIcon :name="WAY_ICONS[mark.way]" class="block size-3.5" />
          </span>

          <span
            v-for="icon in picture.icons"
            :key="icon.device.id"
            class="xray-icon"
            :style="{
              left: `${icon.x}px`,
              top: `${icon.y}px`,
              opacity: faded(icon.device.way) ? 0.3 : undefined,
            }"
            :data-way="icon.device.way"
            :data-passes-on="icon.device.passesOn || undefined"
            :data-weak="isWeak(icon.device.strength) || undefined"
            :data-sleeps="
              (icon.device.sleeps && !isWeak(icon.device.strength)) || undefined
            "
            aria-hidden="true"
            :data-xray-icon="icon.device.id"
          >
            <UIcon :name="deviceIcon(icon.device)" class="size-3.25" />
          </span>

          <!-- What a network knows and Home Assistant has no device for. -->
          <section
            v-if="picture.nodes"
            class="xray-nodes absolute flex flex-col"
            :style="{
              left: `${picture.nodes.box.x}px`,
              top: `${picture.nodes.box.y}px`,
              width: `${picture.nodes.box.width}px`,
              minHeight: `${picture.nodes.box.height}px`,
            }"
            data-xray-nodes
          >
            <h3
              class="flex h-5 items-center gap-1.75 text-[13.5px] leading-5 font-semibold text-(--xray-highlighted)"
            >
              <UIcon
                :name="MESH_NETWORK_ICON"
                class="size-4.5 text-(--xray-muted)"
                aria-hidden="true"
              />
              {{ t("xray.connections.nodes.title") }}
            </h3>
            <ul class="mt-[13px]">
              <li
                v-for="placed in picture.nodes.icons"
                :key="placed.node.key"
                class="flex flex-col justify-center ps-8"
                :style="{
                  height: `${placed.height}px`,
                  opacity: nodeFaded(placed.node) ? 0.3 : undefined,
                }"
                :data-xray-node="placed.node.key"
              >
                <span
                  class="text-[13px] leading-4 font-semibold break-words text-(--xray-text)"
                >
                  {{ placed.node.name }}
                </span>
                <span class="text-xs leading-3.5 text-(--xray-muted)">
                  {{
                    placed.node.home
                      ? t("xray.connections.nodes.home")
                      : t("xray.connections.nodes.on", {
                          network: protocolName(placed.node.protocol, t),
                        })
                  }}
                </span>
              </li>
            </ul>
            <p class="mt-2 text-[12px] leading-4 text-(--xray-muted)">
              {{ t("xray.connections.nodes.text") }}
            </p>
          </section>

          <span
            v-for="placed in picture.nodes?.icons ?? []"
            :key="`node:${placed.node.key}`"
            class="xray-icon"
            :style="{
              left: `${placed.x}px`,
              top: `${placed.y}px`,
              opacity: nodeFaded(placed.node) ? 0.3 : undefined,
            }"
            :data-way="placed.node.protocol"
            data-passes-on
            aria-hidden="true"
          >
            <UIcon :name="nodeIcon(placed.node)" class="size-3.25" />
          </span>
        </template>
      </XrayPicture>

      <!-- Under the picture, never on it: at the cut, nothing on a room. -->
      <XrayPictureFrame
        ref="frame"
        class="flex shrink-0 items-end gap-2 px-4 pt-2 pb-4"
        data-xray-connections-frame
        :picture="drawn"
        :handlers="drawn?.handlers"
        zoom="shrink-0"
      >
        <div class="flex min-w-0 flex-1 flex-wrap items-end gap-2">
          <UButton
            v-if="(drawn?.belowCount ?? 0) > 0"
            class="xray-float shrink-0"
            icon="i-mdi-chevron-down"
            color="neutral"
            variant="ghost"
            data-xray-picture-more-below
            @click="drawn?.showNext()"
          >
            {{ t("xray.look.more_below", { count: drawn?.belowCount ?? 0 }) }}
          </UButton>
          <UButton
            v-if="(drawn?.rightCount ?? 0) > 0"
            class="xray-float shrink-0"
            icon="i-mdi-chevron-right"
            color="neutral"
            variant="ghost"
            data-xray-picture-more-right
            @click="drawn?.showRight()"
          >
            {{ t("xray.look.more_right", { count: drawn?.rightCount ?? 0 }) }}
          </UButton>
          <ul
            class="xray-float flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1 px-2.5 py-2 text-xs font-medium text-(--xray-muted) sm:gap-x-4 sm:gap-y-1.5 sm:px-3.5 sm:py-2.5 sm:text-[12.5px]"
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
                <span class="ms-1 max-sm:hidden">
                  {{ t("xray.connections.legend.passes_on_text") }}
                </span>
              </span>
            </li>
            <li class="flex items-center gap-2">
              <span
                class="inline-block w-7.5 border-t-[2.8px] border-(--xray-border-2)"
                aria-hidden="true"
              />
              <span>
                <b class="font-semibold text-(--xray-text)">
                  {{ t("xray.connections.legend.backbone") }}
                </b>
                <span class="ms-1 max-sm:hidden">
                  {{ t("xray.connections.legend.backbone_text") }}
                </span>
              </span>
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
      </XrayPictureFrame>
    </div>

    <XrayConnectionsSide
      class="border-t border-default bg-default lg:w-85 lg:shrink-0 lg:overflow-y-auto lg:border-t-0 lg:border-l"
      :connections="connections"
      :weak-of="weakOnly ? only : undefined"
      picks-weak
      @weak="pick($event, true)"
      @all="pick(undefined)"
    />
  </div>
</template>
