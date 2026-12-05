<script setup lang="ts">
/**
 * X-ray inside one room: its devices in groups, the doors to other rooms
 * where a link leaves it, and beside it, in words, what I know.
 *
 * Followed live, see `useXrayArea` for what asks for it again. The open
 * device is in the address, so a reload or a shared link opens the same
 * one.
 */
import { computed, onBeforeUnmount, onMounted } from "vue";
import { useRoute, useRouter } from "vue-router";
import { areaIcon } from "../../area-icons";
import { navigateInHomeAssistant, useHass } from "../../hass";
import { useSpookSettings } from "../../composables/settings";
import { useStrings } from "../../composables/strings";
import { keptQuery } from "../../composables/xray-lens";
import { useXrayArea } from "../../composables/xray-area";
import { layoutRoom, readRoom, type Door } from "../../xray-area";
import { doorWords, roomNames } from "../../xray-area-words";
import SpookGhost from "../SpookGhost.vue";
import XrayProblem from "./XrayProblem.vue";
import XrayRoomPicture from "./XrayRoomPicture.vue";
import XrayRoomSide from "./XrayRoomSide.vue";

const props = defineProps<{ areaId: string }>();
const t = useStrings();
const hass = useHass();
const route = useRoute();
const router = useRouter();
// Back where it came from: the lens and the view it was in.
const wholeHome = computed(() => ({
  path: "/xray",
  query: keptQuery(route.query),
}));
const { view, problem, retrying, retry } = useXrayArea(props.areaId);
const { settings } = useSpookSettings();

// Where a device gets its room, in Home Assistant.
const DEVICES_PATH = "/config/devices/dashboard";

const area = computed(() => view.value?.area?.area ?? undefined);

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

const floor = computed(() => floorOf(props.areaId)?.name);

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

/** The device open, by the address. One at a time. */
const openId = computed(() => {
  const device = route.query.device;
  return typeof device === "string" ? device : undefined;
});

const open = computed(() =>
  openId.value === undefined ? undefined : room.value?.tileOf.get(openId.value),
);

const layout = computed(() =>
  room.value
    ? layoutRoom(
        room.value,
        (door) => words.value[room.value!.doors.indexOf(door)] ?? "",
        open.value?.id,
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
const empty = computed(
  () =>
    room.value &&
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

    <div
      v-else-if="!area || !room || !names || !layout"
      class="mx-auto flex max-w-110 flex-1 flex-col items-center justify-center gap-3 px-6 py-16 text-center"
      data-xray-missing
    >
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
    </div>

    <div v-else class="flex min-h-0 flex-1 flex-col lg:flex-row">
      <XrayRoomPicture
        class="h-[70dvh] shrink-0 lg:h-auto lg:flex-1 lg:shrink"
        :room="room"
        :layout="layout"
        :names="names"
        :area="area"
        :floor="floor"
        :door-words="words"
        :door-arrows="arrows"
        :door-icons="icons"
        :open-id="open?.id"
        @select="select"
      />
      <XrayRoomSide
        class="border-t border-default bg-default lg:w-85 lg:shrink-0 lg:overflow-y-auto lg:border-t-0 lg:border-l"
        :room="room"
        :names="names"
        :area="area"
        :floor="floor"
        :open="open"
        :door-words="words"
        :door-icons="icons"
        :low-at="settings?.low_battery_level"
        @close="close"
      />
    </div>
  </div>
</template>
