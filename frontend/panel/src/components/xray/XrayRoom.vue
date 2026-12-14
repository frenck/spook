<script setup lang="ts">
/**
 * X-ray inside one room: its devices in groups, the doors to other rooms
 * where a link leaves it, and beside it, in words, what I know.
 *
 * Followed live, see `useXrayArea` for what asks for it again. The open
 * device is in the address, so a reload or a shared link opens the same
 * one.
 *
 * Through the Problems lens, the same room: what wants a look stands out,
 * the rest steps back, and beside it every reason. See `useXrayRoomProblems`.
 *
 * Through the What uses it lens, the same room: each device carries its
 * mark, and beside it what uses something here, or with a device picked,
 * what uses that one. The counts are those of the whole home, read the
 * same way for this room alone, so a room and the home never disagree.
 */
import {
  computed,
  onBeforeUnmount,
  onMounted,
  ref,
  useTemplateRef,
  watch,
  type ComponentPublicInstance,
} from "vue";
import { useRoute, useRouter } from "vue-router";
import { areaIcon } from "../../area-icons";
import { navigateInHomeAssistant, useHass } from "../../hass";
import { provideRoomOutside } from "../../composables/room-outside";
import { useSpookSettings } from "../../composables/settings";
import { useStrings } from "../../composables/strings";
import { keptQuery } from "../../composables/xray-lens";
import { useXrayArea } from "../../composables/xray-area";
import { useFromRepair } from "../../composables/xray-from-repair";
import { useXrayRoomProblems } from "../../composables/xray-problems";
import { useXrayUses } from "../../composables/xray-uses";
import { homeOfArea, readHome } from "../../xray";
import {
  layoutRoom,
  type DrawnChips,
  readRoom,
  roomTileHeight,
  type Door,
} from "../../xray-area";
import { doorWords, roomNames } from "../../xray-area-words";
import { countOf, readUses } from "../../xray-uses";
import SpookGhost from "../SpookGhost.vue";
import XrayFromRepair from "./XrayFromRepair.vue";
import XrayProblem from "./XrayProblem.vue";
import XrayProblemsLegend from "./XrayProblemsLegend.vue";
import XrayProblemsRoomSide from "./XrayProblemsRoomSide.vue";
import XrayReadFailed from "./XrayReadFailed.vue";
import XrayRoomPicture from "./XrayRoomPicture.vue";
import XrayRoomOutside from "./XrayRoomOutside.vue";
import XrayRoomSide from "./XrayRoomSide.vue";
import XrayUsesLegend from "./XrayUsesLegend.vue";
import XrayUsesRoomDevice from "./XrayUsesRoomDevice.vue";
import XrayUsesSide from "./XrayUsesSide.vue";
import type { XrayRoomFloor } from "./XrayRoomWhere.vue";

const props = defineProps<{
  areaId: string;
  /** Rooms, without. Fixed for the life of the page: it is keyed by it. */
  lens?: "rooms" | "problems" | "who_uses";
}>();
const t = useStrings();
const hass = useHass();
const route = useRoute();
const router = useRouter();
// Back where it came from: the lens and the view it was in.
const wholeHome = computed(() => ({
  path: "/xray",
  query: keptQuery(route.query),
}));
const followed = useXrayArea(props.areaId);
const view = followed.view;
// What wants a look, only asked for through the Problems lens.
const look =
  props.lens === "problems" ? useXrayRoomProblems(props.areaId) : undefined;
// What uses what, only asked for through the What uses it lens.
const uses = props.lens === "who_uses" ? useXrayUses() : undefined;

const problem = computed(
  () => followed.problem.value ?? look?.problem.value ?? uses?.problem.value,
);
const retrying = computed(
  () =>
    followed.retrying.value ||
    (look?.retrying.value ?? false) ||
    (uses?.retrying.value ?? false),
);
const retry = () => {
  if (followed.problem.value) {
    followed.retry();
  }
  if (look?.problem.value) {
    look.retry();
  }
  if (uses?.problem.value) {
    uses.retry();
  }
};

const problems = computed(() => look?.problems.value ?? undefined);
// Opened from a repair: which one, read from the room's own answer. A room
// gone since, or one whose answer failed, cannot say it: then the whole
// home does, so the way back stays.
const {
  repair: fromRepair,
  failed: fromRepairUnread,
  retrying: fromRepairRetrying,
  retry: fromRepairRetry,
} = useFromRepair(
  problems,
  () =>
    look !== undefined &&
    (look.problems.value === null || look.problem.value !== undefined),
);
// In a room where nothing wants a look, nothing steps back either. With
// only a repair in it, every device is fine and steps back.
const lookAt = computed(() => {
  const devices = Object.keys(problems.value?.devices ?? {});
  const repairs = problems.value?.places.some(
    (place) => place.area === props.areaId && place.repairs.length > 0,
  );
  return devices.length > 0 || repairs ? new Set(devices) : undefined;
});
const { settings } = useSpookSettings();

// The whole home's counts, read for this room alone: the same things the
// room draws, a tile each, so "used" and "found nowhere" count tiles.
const usesReading = computed(() => {
  const counts = uses?.counts.value;
  const overview = view.value?.overview;
  if (!counts || !overview) {
    return undefined;
  }
  const home = homeOfArea(readHome(overview), props.areaId);
  return home ? readUses(home, overview, counts) : undefined;
});
const areaCount = computed(() => {
  const counts = uses?.counts.value;
  return counts ? countOf(counts.areas, props.areaId) : undefined;
});

// Where a device gets its room, in Home Assistant.
const DEVICES_PATH = "/config/devices/dashboard";

const area = computed(() => view.value?.area?.area ?? undefined);

// Whether the room is outside, from the overview the page has already.
const place = computed(() =>
  view.value?.overview.areas.find((each) => each.id === props.areaId),
);
// Its mark is held here, not by the switch: a reload of Spook hides the
// switch, and a mark still waiting is asked again once Spook is back.
provideRoomOutside(props.areaId, place);

const room = computed(() =>
  view.value?.area ? readRoom(view.value.area, view.value.overview) : undefined,
);

const names = computed(() =>
  view.value?.area
    ? roomNames(view.value.area, view.value.overview, t)
    : undefined,
);

const floorOf = (areaId: string | null) =>
  view.value?.overview.floors.find((floor) =>
    floor.areas.includes(areaId ?? ""),
  );

const floor = computed((): XrayRoomFloor | undefined => {
  const on = floorOf(props.areaId);
  return on ? { id: on.id, name: on.name } : undefined;
});

const words = computed(() =>
  room.value && names.value
    ? room.value.doors.map((door) => doorWords(door, names.value!, t))
    : [],
);

/** Up a floor, down one, or along: by the levels the user gave them. */
const arrowOf = (door: Door): "up" | "down" | "along" => {
  const here = floorOf(props.areaId)?.level;
  const there = floorOf(door.area)?.level;
  if (here === null || here === undefined) {
    return "along";
  }
  if (there === null || there === undefined || there === here) {
    return "along";
  }
  return there > here ? "up" : "down";
};

const arrows = computed(() => room.value?.doors.map(arrowOf) ?? []);

const icons = computed(
  () =>
    room.value?.doors.map((door) =>
      door.area === null
        ? "i-mdi-help-circle-outline"
        : areaIcon(
            view.value?.overview.areas.find((each) => each.id === door.area)
              ?.icon,
          ),
    ) ?? [],
);

/** Where a picked device is, in words: the room, and its floor. */
const where = computed(() =>
  new Intl.ListFormat(hass.value.language || "en", { type: "unit" }).format(
    [area.value?.name, floor.value?.name].filter(
      (part): part is string => part !== undefined,
    ),
  ),
);

/** The device open, by the address. One at a time. */
const openId = computed(() => {
  const device = route.query.device;
  return typeof device === "string" ? device : undefined;
});

const open = computed(() =>
  openId.value === undefined ? undefined : room.value?.tileOf.get(openId.value),
);

// The first words of the side of the device picked under What uses it. The
// strip over its chips says them too, so the two never differ: under a
// narrow picture the side is out of sight, and the pick is the question.
const pickedSays = ref<string>();
// By the tile, not the ID in the address: a twin opens the same tile, and
// the side, keyed by it, reads nothing new to say again.
watch(
  () => open.value?.id,
  () => {
    pickedSays.value = undefined;
  },
);
const openSays = computed(() => {
  if (props.lens !== "who_uses" || !open.value) {
    return undefined;
  }
  return pickedSays.value ?? null;
});

/** The network of the picked device, by its integration, like Zigbee. */
const openNetwork = computed(
  () =>
    view.value?.overview.devices.find((device) => device.id === open.value?.id)
      ?.integration_name ?? undefined,
);
/**
 * Whether places use a picked hub itself and a device behind it: then its
 * side says how many of those name a device behind it. One found only that
 * way says so on its own page already.
 */
const openOwnUse = computed(() => {
  const thing = open.value
    ? usesReading.value?.things.get(open.value.id)
    : undefined;
  return thing !== undefined && thing.places > 0 && thing.behind > 0;
});
// How tall those words are, measured once drawn: one line and the way to
// the side, until then.
const openLead = ref(80);
// How tall the chips of entities are, measured once drawn.
const drawnChips = ref<DrawnChips>({});

const pickedSide = useTemplateRef<ComponentPublicInstance>("pickedSide");
/** To the side, where what uses the picked device is said in full. */
const toSide = () => {
  (pickedSide.value?.$el as HTMLElement | undefined)?.focus();
};

const layout = computed(() =>
  room.value
    ? layoutRoom(
        room.value,
        (door) => words.value[room.value!.doors.indexOf(door)] ?? "",
        open.value?.id,
        roomTileHeight(room.value.groups),
        props.lens === "who_uses" ? openLead.value : 0,
        drawnChips.value,
      )
    : undefined,
);

/** Opens a device, or closes it when it is the open one. */
const select = (id: string) => {
  const device = open.value?.id === id ? undefined : id;
  void router.replace({ query: { ...route.query, device } });
};

const close = () => {
  if (openId.value !== undefined) {
    void router.replace({ query: { ...route.query, device: undefined } });
  }
};

const onKeydown = (event: KeyboardEvent) => {
  if (event.key === "Escape" && open.value) {
    close();
  }
};
onMounted(() => document.addEventListener("keydown", onKeydown));
onBeforeUnmount(() => document.removeEventListener("keydown", onKeydown));

// Nothing to draw: no devices, nothing placed here on its own, no doors.
// Under Problems, a repair in the room is still something to say, like
// Spook's own about an empty room: the side says it. Under What uses it,
// so is a place that names the room itself, like an automation that
// turns on its lights by area: the side counts it, as the tool does.
const empty = computed(
  () =>
    room.value &&
    !problems.value?.places.some(
      (place) => place.area === props.areaId && place.repairs.length > 0,
    ) &&
    areaCount.value === undefined &&
    room.value.count === 0 &&
    room.value.loose.length === 0 &&
    room.value.doors.length === 0,
);

const openDevices = (event: MouseEvent) => {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) {
    return;
  }
  if (navigateInHomeAssistant(DEVICES_PATH)) {
    event.preventDefault();
  }
};
</script>

<template>
  <div class="xray flex min-h-0 flex-1 flex-col" data-xray-page>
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
      v-else-if="
        !view ||
        (look && look.problems.value === undefined) ||
        (uses && uses.counts.value === undefined)
      "
      class="flex flex-1 flex-col items-center justify-center gap-4 px-6 py-16 text-center"
      role="status"
      data-xray-loading
    >
      <SpookGhost :light="!hass.themes.darkMode" mood="looking" :size="72" />
      <p class="text-sm text-muted">{{ t("xray.loading") }}</p>
    </div>

    <div
      v-else-if="!area || !room || !names || !layout"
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
      <h2 class="font-display text-lg font-bold text-highlighted">
        {{ t("xray.room.missing.title") }}
      </h2>
      <p class="text-sm text-muted">{{ t("xray.room.missing.text") }}</p>
      <UButton
        :to="wholeHome"
        icon="i-mdi-arrow-left"
        color="neutral"
        variant="outline"
        :label="t('xray.room.back')"
        class="mt-2"
      />
    </div>

    <div
      v-else-if="empty"
      class="mx-auto flex max-w-110 flex-1 flex-col items-center justify-center gap-3 px-6 py-16 text-center"
      data-xray-empty
    >
      <SpookGhost :light="!hass.themes.darkMode" mood="shrug" :size="72" />
      <h2 class="font-display text-lg font-bold text-highlighted">
        {{ t("xray.room.empty.title") }}
      </h2>
      <p class="text-sm text-muted">
        {{ t("xray.room.empty.text", { area: area.name }) }}
      </p>
      <div class="mt-2 flex flex-wrap justify-center gap-2">
        <UButton
          :href="DEVICES_PATH"
          external
          icon="i-mdi-devices"
          :label="t('xray.room.empty.open_devices')"
          @click="openDevices"
        />
        <UButton
          :to="wholeHome"
          icon="i-mdi-arrow-left"
          color="neutral"
          variant="outline"
          :label="t('xray.room.back')"
        />
      </div>
      <!-- A garden or a shed is often empty, and is still outside. -->
      <XrayRoomOutside v-if="place" class="mt-6 w-full text-left" />
    </div>

    <div v-else class="flex min-h-0 flex-1 flex-col lg:flex-row">
      <XrayRoomPicture
        class="min-h-[85dvh] shrink-0 lg:min-h-0 lg:flex-1 lg:shrink"
        :room="room"
        :layout="layout"
        :names="names"
        :area="area"
        :floor="floor"
        :door-words="words"
        :door-arrows="arrows"
        :door-icons="icons"
        :open-id="open?.id"
        :lens="lens"
        :look="lookAt"
        :uses="usesReading"
        :open-says="openSays"
        @select="select"
        @side="toSide"
        @lead="(height) => (openLead = height)"
        @chips="(of, height) => (drawnChips = { ...drawnChips, [of]: height })"
      >
        <template v-if="fromRepair" #bar>
          <XrayFromRepair
            :repair="fromRepair"
            class="pointer-events-auto"
            @pointerdown.stop
            @wheel.stop
          />
        </template>
        <template v-if="lens === 'problems'" #legend>
          <XrayProblemsLegend
            room
            class="pointer-events-auto max-w-full"
            @pointerdown.stop
            @wheel.stop
          />
        </template>
        <template v-else-if="usesReading" #legend>
          <XrayUsesLegend
            :used="usesReading.used"
            :nowhere="usesReading.nowhere.length"
            :behind="usesReading.behind"
            room
            class="pointer-events-auto max-w-full"
            @pointerdown.stop
            @wheel.stop
          />
        </template>
      </XrayRoomPicture>
      <XrayProblemsRoomSide
        v-if="lens === 'problems' && problems"
        class="border-t border-default bg-default lg:w-85 lg:shrink-0 lg:overflow-y-auto lg:border-t-0 lg:border-l"
        :problems="problems"
        :area="area"
        :overview="view.overview"
        :from-repair="fromRepair"
      />
      <template v-else-if="usesReading">
        <XrayUsesRoomDevice
          v-if="open"
          :key="open.id"
          ref="pickedSide"
          class="border-t border-default bg-default lg:w-85 lg:shrink-0 lg:overflow-y-auto lg:border-t-0 lg:border-l"
          :device-id="open.id"
          :name="open.name"
          :where="where"
          :network="openNetwork"
          :own-use="openOwnUse"
          :overview="view.overview"
          @close="close"
          @says="(words) => (pickedSays = words)"
        />
        <XrayUsesSide
          v-else
          class="border-t border-default bg-default lg:w-85 lg:shrink-0 lg:overflow-y-auto lg:border-t-0 lg:border-l"
          :reading="usesReading"
          :area="area"
          :area-count="areaCount"
          :loose="room.loose.length"
        >
          <XrayRoomOutside v-if="place" />
        </XrayUsesSide>
      </template>
      <XrayRoomSide
        v-else
        class="border-t border-default bg-default lg:w-85 lg:shrink-0 lg:overflow-y-auto lg:border-t-0 lg:border-l"
        :room="room"
        :names="names"
        :area="area"
        :floor="floor?.name"
        :open="open"
        :door-words="words"
        :door-icons="icons"
        :low-at="settings?.low_battery_level"
        :place="place"
        @close="close"
      />
    </div>
  </div>
</template>
