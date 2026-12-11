<script setup lang="ts">
/**
 * One device under the What uses it lens: what uses it, grouped by what it
 * does with it, as a picture or a list, and beside it in words. Asked only
 * here, so the walk home pays nothing for it. See `xray-impact.ts`.
 *
 * The picture needs width: from about 42rem of its own pane, the room and
 * its places side by side. Below that it is the list, measured on the pane,
 * not the window: beside the side panel a wide window can still be narrow.
 */
import type { XrayFocus } from "@spook/shared/websocket/xray-focus";
import type { XrayFocusDevice } from "@spook/shared/websocket/xray-focus";
import type { XrayOverview } from "@spook/shared/websocket/xray-overview";
import { computed } from "vue";
import { useRoute } from "vue-router";
import { areaIcon } from "../../area-icons";
import { useStrings } from "../../composables/strings";
import { fromRepairQuery } from "../../composables/xray-from-repair";
import { useXrayImpact } from "../../composables/xray-impact";
import { keptQuery, useXrayPageLens } from "../../composables/xray-lens";
import { useXrayView } from "../../composables/xray-view";
import { useHass } from "../../hass";
import { deviceIconOf } from "../../xray-area-icons";
import { drawnAs, readThings } from "../../xray";
import { focusPath } from "../../xray-focus";
import { hasBehind, readHub } from "../../xray-hub";
import { readImpact } from "../../xray-impact";
import SpookGhost from "../SpookGhost.vue";
import XrayFocusBar from "./XrayFocusBar.vue";
import XrayHubCanvas from "./XrayHubCanvas.vue";
import XrayHubList from "./XrayHubList.vue";
import XrayHubSide from "./XrayHubSide.vue";
import XrayImpactCanvas from "./XrayImpactCanvas.vue";
import XrayImpactList from "./XrayImpactList.vue";
import XrayImpactSide from "./XrayImpactSide.vue";
import XrayProblem from "./XrayProblem.vue";

const props = defineProps<{
  focus: XrayFocus;
  device: XrayFocusDevice;
  overview: XrayOverview;
  title: string;
}>();
const t = useStrings();
const hass = useHass();
const route = useRoute();
const lens = useXrayPageLens("device");
const { view, remember } = useXrayView();
const { impact, problem, retrying, retry } = useXrayImpact(props.device.id);

const reading = computed(() =>
  impact.value ? readImpact(impact.value) : undefined,
);
const language = computed(() => hass.value.language || "en");

// A device with something behind it gets what leans on that: the same
// answer, read another way.
const hub = computed(() =>
  impact.value && hasBehind(impact.value)
    ? readHub(impact.value, props.overview)
    : undefined,
);

/** A device behind the hub by its name, the way the overview has it. */
const deviceName = (deviceId: string): string =>
  props.overview.devices.find((device) => device.id === deviceId)?.name ??
  deviceId;

/** Its network, by its integration, like Zigbee. */
const network = computed(() => {
  const overviewDevice = props.overview.devices.find(
    (device) => device.id === props.device.id,
  );
  return overviewDevice?.integration_name ?? undefined;
});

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

// What it is and its icon, the way its room draws the thing.
const things = computed(() => readThings(props.overview));
const drawn = computed(() => drawnAs(props.device, things.value));

/** At most this many neighbours drawn in its room. */
const NEIGHBOURS = 6;

const room = computed(() => {
  const area = props.focus.area;
  return area
    ? {
        name: area.name,
        floor: props.focus.floor?.name,
        icon: areaIcon(area.icon),
      }
    : { name: t("xray.room.door.no_room"), icon: "i-mdi-help-circle-outline" };
});

/**
 * The other things in its room: physical ones, each once. A twin of this
 * device is this device, whichever of the two is opened.
 */
const others = computed(() => {
  const leader = props.device.twin_of ?? props.device.id;
  const twins = new Set([
    leader,
    ...props.overview.devices
      .filter((device) => device.twin_of === leader)
      .map((device) => device.id),
  ]);
  const ids = props.focus.area
    ? (props.overview.areas.find((area) => area.id === props.focus.area!.id)
        ?.devices ?? [])
    : props.overview.no_room;
  const devices = new Map(
    props.overview.devices.map((device) => [
      device.id,
      drawnAs(device, things.value),
    ]),
  );
  return ids
    .map((id) => devices.get(id))
    .filter(
      (device) =>
        device !== undefined &&
        device.twin_of === null &&
        device.kind !== "service" &&
        !twins.has(device.id),
    )
    .map((device) => ({
      id: device!.id,
      name: device!.name,
      icon: deviceIconOf(device!),
    }));
});

const where = computed(() =>
  new Intl.ListFormat(language.value, { type: "unit" }).format(
    [room.value.name, room.value.floor].filter(
      (part): part is string => part !== undefined,
    ),
  ),
);

/**
 * The same device under Rooms: its walk home. Only the lens changes, so
 * the repair the page was opened from stays, as with the lens switch.
 */
const wayHome = computed(() => {
  const query = keptQuery(route.query);
  delete query.lens;
  Object.assign(query, fromRepairQuery(route.query));
  return { path: focusPath(props.device.id), query };
});
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col lg:flex-row" data-xray-impact>
    <div
      class="xray-canvas xray-backdrop min-h-0 lg:min-w-0 lg:flex-1 lg:overflow-y-auto"
      data-xray-focus-main
    >
      <div class="@container flex flex-col gap-6 p-4 sm:p-6">
        <h2
          class="sr-only"
          tabindex="-1"
          data-xray-focus-heading
          data-xray-landing
        >
          {{ title }}
        </h2>
        <XrayFocusBar
          :focus="focus"
          :title="title"
          :lens="lens"
          :view="view"
          @choose="remember"
        />
        <slot name="over" />

        <XrayProblem
          v-if="problem"
          :problem="problem"
          :retrying="retrying"
          @retry="retry"
        />
        <div
          v-else-if="!reading"
          class="flex flex-col items-center gap-4 py-16 text-center"
          role="status"
          data-xray-loading
        >
          <SpookGhost
            :light="!hass.themes.darkMode"
            mood="looking"
            :size="72"
          />
          <p class="text-sm text-muted">{{ t("xray.loading") }}</p>
        </div>
        <template v-else-if="hub">
          <header data-xray-hub-head>
            <h3
              class="font-display text-2xl font-bold text-(--xray-highlighted)"
            >
              {{ t("xray.uses.hub.title", { device: device.name }) }}
            </h3>
            <p class="mt-1 text-sm text-(--xray-muted)">
              {{ t(`xray.uses.hub.lead.${device.state}`) }}
            </p>
          </header>
          <XrayHubCanvas
            v-if="view === 'picture'"
            class="@max-[42rem]:hidden!"
            :reading="hub"
            :hub="{
              id: device.id,
              name: device.name,
              icon: deviceIconOf(drawn),
            }"
            :where="where"
            :network="network"
          />
          <XrayHubList
            :class="view === 'picture' ? '@min-[42rem]:hidden!' : undefined"
            :reading="hub"
            :hub="device.name"
            :device-name="deviceName"
            :entity-name="entityName"
          />
        </template>
        <template v-else>
          <XrayImpactCanvas
            v-if="view === 'picture'"
            class="@max-[42rem]:hidden!"
            :reading="reading"
            :device="{
              id: device.id,
              name: device.name,
              icon: deviceIconOf(drawn),
            }"
            :model="device.model ?? undefined"
            :room="room"
            :neighbours="others.slice(0, NEIGHBOURS)"
            :more="Math.max(0, others.length - NEIGHBOURS)"
            :entity-name="entityName"
          />
          <XrayImpactList
            :class="view === 'picture' ? '@min-[42rem]:hidden!' : undefined"
            :reading="reading"
            :device="device.name"
            :entity-name="entityName"
          />
        </template>
      </div>
    </div>

    <XrayHubSide
      v-if="hub"
      class="border-t border-default bg-default lg:w-85 lg:shrink-0 lg:overflow-y-auto lg:border-t-0 lg:border-l"
      :reading="hub"
      :name="device.name"
      :where="where"
      :network="network"
      :way-home="wayHome"
      :device-page="focus.pages.device"
    >
      <template #head>
        <slot name="side" />
      </template>
    </XrayHubSide>
    <XrayImpactSide
      v-else-if="reading"
      class="border-t border-default bg-default lg:w-85 lg:shrink-0 lg:overflow-y-auto lg:border-t-0 lg:border-l"
      :reading="reading"
      :name="device.name"
      :where="where"
      :way-home="wayHome"
      :device-page="focus.pages.device"
    >
      <template #head>
        <slot name="side" />
      </template>
    </XrayImpactSide>
    <!-- Without a reading, what the page brings beside it still has a
         place: the repair it was opened from. -->
    <aside
      v-else-if="$slots.side"
      class="flex flex-col gap-6 border-t border-default bg-default p-5 sm:p-6 lg:w-85 lg:shrink-0 lg:overflow-y-auto lg:border-t-0 lg:border-l"
      data-xray-impact-repair-side
    >
      <slot name="side" />
    </aside>
  </div>
</template>
