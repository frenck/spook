<script setup lang="ts">
/**
 * The Connections lens on the whole home: how each device reaches Home
 * Assistant. The same house as Rooms, an icon per device in a run per
 * network, and the backbone of each network over it: the ways in of the
 * devices that pass others on. Not every link: that would be a knot.
 *
 * The connections are asked for here, and only here: Rooms never pays for
 * them. Worked out by the backend and followed live, see
 * `composables/xray-connections.ts`.
 */
import type { XrayOverview } from "@spook/shared/websocket/xray-overview";
import { computed, ref, watch } from "vue";
import { useRoute } from "vue-router";
import { useNow } from "../../composables/now";
import { useStrings } from "../../composables/strings";
import { keptQuery } from "../../composables/xray-lens";
import { useXrayConnections } from "../../composables/xray-connections";
import type { XrayView } from "../../composables/xray-view";
import { useHass } from "../../hass";
import { layoutHome, type DrawnFloor, type Home } from "../../xray";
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
} from "../../xray-connections-layout";
import { oldestWords, protocolName } from "../../xray-connections-words";
import SpookGhost from "../SpookGhost.vue";
import XrayBar from "./XrayBar.vue";
import XrayConnectionsList from "./XrayConnectionsList.vue";
import XrayConnectionsSide from "./XrayConnectionsSide.vue";
import XrayConnectionsTile from "./XrayConnectionsTile.vue";
import XrayPicture from "./XrayPicture.vue";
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

// The house of Rooms, with tiles as tall as their runs of icons. The tiles
// say nothing under their icons: what needs a look is in the list.
const layout = computed(() =>
  connections.value
    ? layoutHome(
        props.home,
        () => undefined,
        connectionSizes(connections.value, props.home.noRoom),
      )
    : undefined,
);

const picture = computed(() =>
  layout.value && connections.value
    ? placeConnections(layout.value, connections.value, props.home.noRoom)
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

/** One network on its own, or all of them. */
const only = ref<Protocol>();
// A network that went is no network to show on its own: all again. A read
// that failed says nothing of what went: the choice stays.
watch(connections, (now) => {
  if (
    only.value !== undefined &&
    now !== undefined &&
    !now.protocols.some((summary) => summary.protocol === only.value)
  ) {
    only.value = undefined;
  }
});
const faded = (way: string) =>
  only.value !== undefined && way !== only.value ? true : undefined;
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

// A floor's name leads to that floor, through this lens and in this view.
const floorTo = (floor: DrawnFloor) => ({
  path: `/xray/floor/${floor.id}`,
  query: keptQuery(route.query),
});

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
      class="relative flex h-[70dvh] shrink-0 lg:h-auto lg:min-w-0 lg:flex-1 lg:shrink"
    >
      <XrayPicture
        class="min-w-0 flex-1"
        :home="home"
        :layout="sized ?? layout"
        :heard-of="() => []"
        :floor-to="floorTo"
      >
        <template #tile="{ tile, floor }">
          <XrayConnectionsTile
            :tile="tile"
            :floor="floor"
            :connections="connections"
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
              v-for="line in picture.lines"
              :key="line.backbone.key"
              :data-way="line.backbone.protocol"
              :opacity="faded(line.backbone.protocol) ? 0.16 : undefined"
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

        <template #legend>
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
              <span
                class="inline-block w-7.5 border-t-[2.8px] border-(--xray-border-2)"
                aria-hidden="true"
              />
              <span>
                <b class="font-semibold text-(--xray-text)">
                  {{ t("xray.connections.legend.backbone") }}
                </b>
                {{ t("xray.connections.legend.backbone_text") }}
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
        </template>
      </XrayPicture>

      <!-- One column, so the rows under the bar move down when it wraps on a phone. -->
      <div
        class="pointer-events-none absolute top-4 right-4 left-4 flex flex-col gap-2"
      >
        <XrayBar
          lens="connections"
          :view="view"
          floating
          @choose="emit('choose', $event)"
        />

        <!-- The second row: one network at a time, and how old the oldest reading is. -->
        <div class="flex flex-wrap items-start justify-between gap-2">
          <div
            class="xray-float xray-segments pointer-events-auto overflow-x-auto"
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
              v-for="summary in connections.protocols"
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
    </div>

    <XrayConnectionsSide
      class="border-t border-default bg-default lg:w-85 lg:shrink-0 lg:overflow-y-auto lg:border-t-0 lg:border-l"
      :connections="connections"
    />
  </div>
</template>
