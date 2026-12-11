<script setup lang="ts">
/**
 * The Connections lens on the whole home: how each device reaches Home
 * Assistant. The same house as Rooms, an icon per device in a run per
 * network, and every line over it: each device's own way in, or the line
 * to its hub. All at full strength: the order they are drawn in ranks
 * them, see `xray-connections-drawing.ts`. Pointing at a line, giving it
 * the focus or picking it pulls it forward, and a card under the picture
 * says it in words, in the place of the legend.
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
  onBeforeUnmount,
  onMounted,
  ref,
  useTemplateRef,
  watch,
} from "vue";
import { useRoute, useRouter } from "vue-router";
import { useKeptFocus } from "../../composables/kept-focus";
import { keptQuery } from "../../composables/xray-lens";
import { useNow } from "../../composables/now";
import { useStrings } from "../../composables/strings";
import { useConnectionLines } from "../../composables/xray-connection-lines";
import { useReadablePane } from "../../composables/xray-readable";
import { useXrayConnections } from "../../composables/xray-connections";
import type { XrayView } from "../../composables/xray-view";
import { useHass } from "../../hass";
import { type DrawnArea, type Home } from "../../xray";
import { deviceIconOf } from "../../xray-area-icons";
import {
  MESH_NETWORK_ICON,
  THREAD_BORDER_ROUTER_ICON,
} from "../../spook-icons";
import {
  isWeak,
  nodeOn,
  type ConnectionNode,
  type HomeLine,
  type Protocol,
} from "../../xray-connections";
import { connectionsFromAnswer } from "../../xray-connections-answer";
import { farEnd, homeEnds } from "../../xray-connections-drawing";
import { WAY_ICONS } from "../../xray-connections-icons";
import {
  connectionSizes,
  placeConnections,
} from "../../xray-connections-layout";
import {
  lineSentences,
  oldestWords,
  protocolName,
} from "../../xray-connections-words";
import { layoutLook } from "../../xray-look-layout";
import SpookGhost from "../SpookGhost.vue";
import XrayBar from "./XrayBar.vue";
import XrayConnectionLines from "./XrayConnectionLines.vue";
import XrayConnectionsKey from "./XrayConnectionsKey.vue";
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
// the list. What is marked outside stands apart, like in Rooms: the lines
// to it run along the ground, see `placeConnections`.
const hasDevices = (area: DrawnArea) => area.devices.length > 0;
const layout = computed(() =>
  connections.value
    ? layoutLook(
        props.home,
        connectionSizes(connections.value, props.home.noRoom),
        readable.value.width || FIRST_WIDTH,
        hasDevices,
        undefined,
        { outsideBeside: true },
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
useKeptFocus(chips, () =>
  chips.value?.querySelector<HTMLElement>("[data-xray-only-all]"),
);

// Escape lets go of a picked line first, then closes the legend of a
// phone, then leaves the weak links, like Back to all networks. Only the
// picture shows a line or the legend: in the list, a pick kept for the way
// back is nothing to let go of.
const onKeydown = (event: KeyboardEvent) => {
  if (event.key !== "Escape" || event.defaultPrevented) {
    return;
  }
  if (props.view === "picture" && lines.escape()) {
    event.preventDefault();
    return;
  }
  if (weakOnly.value) {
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

/** Where each device is in the order of the picture: the keyboard's walk. */
const iconPlace = computed(
  () =>
    new Map(picture.value?.icons.map((icon, index) => [icon.device.id, index])),
);

/**
 * Pointing at a line, giving it the focus or picking it: the lines, as
 * every view of Connections has them.
 */
const lines = useConnectionLines<HomeLine>({
  picture: () => picture.value,
  placeOf: (line) => iconPlace.value.get(line.from),
  endsOf: homeEnds,
  sentences: (line) => {
    const devices = connections.value?.devices ?? new Map();
    const device = devices.get(line.from);
    return lineSentences(
      line,
      {
        from: device?.name ?? line.from,
        to: farEnd(line, devices, connections.value?.nodes ?? []),
      },
      t,
    );
  },
  pictureElement: () => drawn.value?.$el as HTMLElement | undefined,
  overTop: () =>
    (drawn.value?.$el as HTMLElement | undefined)?.querySelector(
      "[data-xray-over]",
    ),
  panBy: (dx, dy) => drawn.value?.panBy(dx, dy),
  view: () =>
    drawn.value
      ? { transform: drawn.value.transform, gliding: drawn.value.gliding }
      : undefined,
  t,
});
const forward = lines.forward;

/**
 * Where a device's icon leads: the room it is in, as its tile does, or No
 * room yet. The icon takes the pointer, so pointing at it pulls its lines
 * forward: as a link of its own to the same place, a select, a middle
 * click or the menu of the link still act on the room, as on the tile
 * under it. The tile stays the one to reach by keyboard.
 */
const roomOfDevice = computed(() => {
  const rooms = new Map<string, string>();
  for (const tile of layout.value?.tiles ?? []) {
    for (const device of tile.area.devices) {
      rooms.set(device.id, `/xray/area/${encodeURIComponent(tile.area.id)}`);
    }
  }
  for (const device of props.home.noRoom) {
    rooms.set(device.id, "/xray/no-room");
  }
  return rooms;
});
const iconLink = (device: string) => {
  const path = roomOfDevice.value.get(device);
  return path === undefined
    ? {}
    : {
        to: { path, query: keptQuery(route.query) },
        tabindex: -1,
        draggable: "false",
      };
};

const lineStepsBack = (line: HomeLine) =>
  (line.protocol === "hub" ? only.value !== undefined : faded(line.protocol)) ||
  (forward.value !== undefined && !forward.value.has(line.key)) ||
  // The weak links of the network picked: only those step forward, and
  // a room followed takes none of them away.
  (weakOnly.value && !isWeak(line.strength)) ||
  (!weakOnly.value &&
    forward.value === undefined &&
    followed.value !== undefined &&
    !followed.value.has(line.from) &&
    !(line.to !== undefined && followed.value.has(line.to)));
// With the weak links of a network: the rest of that network goes grey,
// still in view. Other networks step back as they do for its chip.
const weakRest = (members: HomeLine[]) =>
  weakOnly.value &&
  members.every(
    (line) => line.protocol === only.value && !isWeak(line.strength),
  );

// A node stays where a line of the chosen network ends at it.
const nodeFaded = (node: ConnectionNode) =>
  only.value !== undefined &&
  !nodeOn(node, connections.value?.lines ?? [], only.value)
    ? true
    : undefined;

const oldest = computed(() =>
  connections.value?.oldest
    ? oldestWords(connections.value.oldest, language.value, now.value, t)
    : undefined,
);

/** Whether a line runs over a network I only know the hub of. */
const hasOther = computed(() =>
  (connections.value?.lines ?? []).some((line) => line.protocol === "hub"),
);
/** The network the legend's samples are in: the one picked, or the first. */
const legendWay = computed(
  () => only.value ?? networks.value[0]?.protocol ?? "zigbee",
);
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
    v-else-if="
      connections.nothing &&
      connections.protocols.length === 0 &&
      connections.lines.length === 0
    "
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
        @click="lines.onPictureClick"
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

            <!-- What the lines are, said once, above the house: never on a room. -->
            <p
              class="xray-over-words px-1 text-[12.5px] leading-snug text-(--xray-muted)"
              data-xray-connections-intro
            >
              {{ t("xray.connections.intro") }}
            </p>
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
          <XrayConnectionLines
            :picture="picture"
            :width="picture.width"
            :height="picture.height"
            :lines="lines"
            :steps-back="lineStepsBack"
            :weak-rest="weakRest"
            :from-of="(line) => line.from"
          />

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

          <component
            :is="roomOfDevice.has(icon.device.id) ? 'RouterLink' : 'span'"
            v-for="icon in picture.icons"
            :key="icon.device.id"
            v-bind="iconLink(icon.device.id)"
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
            :data-end="lines.forwardEnds.value.has(icon.device.id) || undefined"
            aria-hidden="true"
            :data-xray-icon="icon.device.id"
            @pointerenter="lines.pointAtDevice($event, icon.device.id)"
            @pointermove="lines.trackOnLine($event)"
            @pointerleave="lines.pointAtDevice($event, undefined)"
          >
            <UIcon :name="deviceIconOf(icon.device)" class="size-3.25" />
          </component>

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
        class="relative flex shrink-0 items-end gap-2 px-4 pt-2 pb-4"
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
          <XrayConnectionsKey
            :lines="lines"
            :way="legendWay"
            :has-other="hasOther"
          />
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
