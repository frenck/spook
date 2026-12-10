<script setup lang="ts">
/**
 * Beside the picture of a room: what I know of the open device, and the
 * links out of the room in words. Only what the answer says.
 *
 * And for an administrator, whether the room is outside, like a garden or
 * a porch: read from the overview the page has, written with
 * `spook/places/update`. Spook ticks then, and the overview says it.
 */
import { setSpookPlaceOutside } from "@spook/shared/websocket/places-update";
import type { XrayArea as XrayOverviewArea } from "@spook/shared/websocket/xray-overview";
import { computed, ref, watch } from "vue";
import { useRoute, type RouteLocationRaw } from "vue-router";
import { navigateInHomeAssistant, useHass } from "../../hass";
import { useStrings } from "../../composables/strings";
import { keptQuery } from "../../composables/xray-lens";
import type { Room, RoomDevice } from "../../xray-area";
import { focusPath } from "../../xray-focus";
import { XRAY_ICON } from "../../spook-icons";
import { batteryWords, type RoomNames } from "../../xray-area-words";
import XrayIcon from "./XrayIcon.vue";

const props = defineProps<{
  room: Room;
  names: RoomNames;
  area: { id: string; name: string };
  floor: string | undefined;
  open: RoomDevice | undefined;
  /** What each door says, in the order of the room's doors. */
  doorWords: string[];
  /** The icon of each door's room, in the same order. */
  doorIcons: string[];
  /** The level a battery is low at, by Spook's setting, once known. */
  lowAt: number | undefined;
  /** The room in the overview, for whether it is outside. */
  place?: XrayOverviewArea;
}>();
defineEmits<{ close: [] }>();
const t = useStrings();
const hass = useHass();
const route = useRoute();
const toast = useToast();

const isAdmin = computed(() => hass.value.user?.is_admin === true);
// What Spook answered, until the overview says it: Spook ticks a moment
// later. Its answer, not the wish: taking back an area on a floor that is
// outside leaves it outside, by its floor.
const saved = ref<Pick<XrayOverviewArea, "outside" | "outside_from">>();
const saving = ref(false);
watch(
  () => [props.place?.outside, props.place?.outside_from],
  () => (saved.value = undefined),
);
const outside = computed(
  () => saved.value?.outside ?? props.place?.outside ?? false,
);
const byFloor = computed(
  () => (saved.value ?? props.place)?.outside_from === "floor",
);

const markOutside = async (wanted: boolean) => {
  const place = props.place;
  if (!place) {
    return;
  }

  saving.value = true;
  try {
    const answer = await setSpookPlaceOutside(
      hass.value,
      "area",
      place.id,
      wanted,
    );
    const area = answer.areas.find((one) => one.id === place.id);
    saved.value = area
      ? { outside: area.outside, outside_from: area.outside_from }
      : { outside: wanted, outside_from: wanted ? "area" : null };
  } catch (error) {
    toast.add({
      color: "error",
      icon: "i-mdi-alert-circle-outline",
      title: t("settings_page.refused"),
      description: (error as { message?: string } | undefined)?.message,
    });
  } finally {
    saving.value = false;
  }
};

interface Row {
  key: string;
  icon: string;
  tone: "bad" | "warn" | "neutral";
  title: string;
  text?: string;
  /** A room it leads to, for a hub or a parent elsewhere. */
  to?: RouteLocationRaw;
}

const BUBBLES = {
  bad: "bg-error/12 text-error",
  warn: "bg-warning/12 text-warning",
  neutral: "bg-elevated text-muted",
} as const;

// Elsewhere in the lens and the view it was in.
const routeOf = (area: string | null): RouteLocationRaw => ({
  path:
    area === null ? "/xray/no-room" : `/xray/area/${encodeURIComponent(area)}`,
  query: keptQuery(route.query),
});

/** Where another device is: here, or the area it is in, null for none. */
const whereIs = (id: string): "here" | { area: string | null } =>
  props.room.devices.has(id) ? "here" : { area: props.names.areaOf(id) };

/** How the open device connects: through a hub, as a part, or alone. */
const connectionOf = (
  device: RoomDevice,
): { text: string; to?: RouteLocationRaw } => {
  const row = device.device;
  const [kind, other] =
    row.hub !== null
      ? (["through", row.hub] as const)
      : row.part_of !== null
        ? (["part_of", row.part_of] as const)
        : ([undefined, undefined] as const);
  if (kind === undefined) {
    return { text: t("xray.room.side.on_its_own") };
  }

  const name = props.names.device(other);
  const values = kind === "through" ? { hub: name } : { parent: name };
  const where = whereIs(other);
  if (where === "here") {
    return { text: t(`xray.room.side.${kind}_here`, values) };
  }
  if (where.area === null) {
    return {
      text: t(`xray.room.side.${kind}_no_room`, values),
      to: routeOf(null),
    };
  }
  return {
    text: t(`xray.room.side.${kind}_there`, {
      ...values,
      area: props.names.area(where.area),
    }),
    to: routeOf(where.area),
  };
};

const rows = computed((): Row[] => {
  const device = props.open;
  if (!device) {
    return [];
  }

  const row = device.device;
  const rows: Row[] = [];
  if (row.manufacturer || row.model) {
    rows.push({
      key: "maker",
      icon: "i-mdi-tag-outline",
      tone: "neutral",
      title: row.manufacturer
        ? t("xray.room.side.made_by", { manufacturer: row.manufacturer })
        : t("xray.room.side.model_only", { model: row.model ?? "" }),
      text:
        row.manufacturer && row.model
          ? t("xray.room.side.model", { model: row.model })
          : undefined,
    });
  }

  const connection = connectionOf(device);
  const behind =
    device.behind === 0
      ? undefined
      : device.behind === 1
        ? t("xray.room.side.hub_one")
        : t("xray.room.side.hub_many", { count: device.behind });
  rows.push({
    key: "integration",
    icon: "i-mdi-transit-connection-variant",
    tone: "neutral",
    title:
      row.integration_name ??
      row.integration ??
      t("xray.room.side.integration_unknown"),
    text: [connection.text, behind].filter(Boolean).join(" "),
    to: connection.to,
  });

  if (device.mark === "unreachable") {
    rows.push({
      key: "unreachable",
      icon: "i-mdi-lan-disconnect",
      tone: "bad",
      title: t("xray.room.side.unreachable_title"),
      text: t("xray.room.side.unreachable"),
    });
  }
  if (device.mark === "off") {
    rows.push({
      key: "off",
      icon: "i-mdi-power-plug-off-outline",
      tone: "neutral",
      title: t("xray.room.side.off_title"),
      text: t("xray.room.side.off"),
    });
  }

  const battery = batteryWords(device.battery, device.low, props.lowAt, t);
  if (battery) {
    rows.push({
      key: "battery",
      icon: device.low
        ? "i-mdi-battery-alert-variant-outline"
        : "i-mdi-battery-outline",
      tone: device.low ? "warn" : "neutral",
      ...battery,
    });
  }

  if (device.integrations > 1) {
    const integrations = [
      ...new Set(
        [row, ...device.twins].flatMap((each) =>
          each.integration_name ? [each.integration_name] : [],
        ),
      ),
    ];
    rows.push({
      key: "twin",
      icon: "i-mdi-content-copy",
      tone: "neutral",
      title: t("xray.room.side.twin_title", { count: device.integrations }),
      text: t("xray.room.side.twin", {
        list: new Intl.ListFormat(hass.value.language || "en", {
          type: "conjunction",
        }).format(integrations),
      }),
    });
  }

  for (const each of [row, ...device.twins]) {
    if (each.area_inherited) {
      rows.push({
        key: `inherited-${each.id}`,
        icon: "i-mdi-home-import-outline",
        tone: "neutral",
        title: t("xray.room.side.inherited_title"),
        text: t("xray.room.side.inherited", { device: each.name }),
      });
    }
  }
  return rows;
});

const devicePath = computed(() =>
  props.open
    ? `/config/devices/device/${encodeURIComponent(props.open.id)}`
    : undefined,
);

const openDevice = (event: MouseEvent) => {
  if (
    !devicePath.value ||
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey
  ) {
    return;
  }
  if (navigateInHomeAssistant(devicePath.value)) {
    event.preventDefault();
  }
};

const notes = computed((): { key: string; text: string }[] => {
  const room = props.room;
  const notes: { key: string; text: string }[] = [];
  const [twin] = room.twins;
  if (twin && room.twins.length === 1) {
    notes.push({
      key: "twins",
      text: t("xray.room.side.twins_one", {
        device: twin.name,
        count: twin.integrations,
      }),
    });
  } else if (room.twins.length > 1) {
    notes.push({
      key: "twins",
      text: t("xray.room.side.twins_many", { count: room.twins.length }),
    });
  }
  if (room.loose.length > 0) {
    notes.push({
      key: "loose",
      text: t("xray.room.side.loose", { count: room.loose.length }),
    });
  }
  if (room.services.length > 0) {
    notes.push({
      key: "services",
      text: t("xray.room.side.services", { count: room.services.length }),
    });
  }
  return notes;
});
</script>

<template>
  <aside class="flex flex-col gap-6 p-5 sm:p-6" data-xray-room-side>
    <header class="flex items-start gap-3">
      <div class="min-w-0 flex-1">
        <h2
          class="font-display text-2xl font-bold break-words text-highlighted"
        >
          {{ open ? open.name : area.name }}
        </h2>
        <p class="mt-1 text-sm text-muted">
          {{
            [open ? area.name : undefined, floor].filter(Boolean).join(" · ")
          }}
        </p>
      </div>
      <UButton
        v-if="open"
        icon="i-mdi-close"
        color="neutral"
        variant="ghost"
        :aria-label="t('xray.room.side.close', { device: open.name })"
        @click="$emit('close')"
      />
    </header>

    <p v-if="!open" class="-mt-3 text-[13.5px] text-muted">
      {{ t("xray.room.side.intro") }}
    </p>

    <section v-if="open" data-xray-know>
      <h3
        class="mb-1 text-xs font-bold tracking-[0.09em] text-dimmed uppercase"
      >
        {{ t("xray.room.side.what_i_know") }}
      </h3>
      <ul class="divide-y divide-default">
        <li v-for="row in rows" :key="row.key" :data-xray-know="row.key">
          <component
            :is="row.to ? 'RouterLink' : 'div'"
            :to="row.to"
            class="flex items-start gap-3 py-3"
            :class="row.to ? 'group rounded-md hover:bg-elevated/50' : ''"
          >
            <span
              class="grid size-7.5 shrink-0 place-items-center rounded-lg"
              :class="BUBBLES[row.tone]"
            >
              <UIcon :name="row.icon" class="size-4" />
            </span>
            <span class="min-w-0 flex-1 text-[13px] leading-snug">
              <strong class="block font-semibold text-highlighted">
                {{ row.title }}
              </strong>
              <span v-if="row.text" class="text-muted">{{ row.text }}</span>
            </span>
            <UIcon
              v-if="row.to"
              name="i-mdi-chevron-right"
              class="mt-2 size-4 shrink-0 text-dimmed group-hover:text-default"
            />
          </component>
        </li>
      </ul>
      <p
        v-if="open.entities.length === 0"
        class="pt-1 text-[12.5px] text-dimmed"
      >
        {{ t("xray.room.side.no_entities") }}
      </p>
      <div class="mt-3 flex flex-wrap gap-2">
        <UButton
          :to="{ path: focusPath(open.id), query: keptQuery(route.query) }"
          :icon="XRAY_ICON"
          :label="t('xray.room.side.way_home')"
          data-xray-focus-device
        />
        <UButton
          :href="devicePath"
          external
          color="neutral"
          variant="outline"
          icon="i-mdi-open-in-new"
          :label="t('xray.room.side.open_in')"
          data-xray-open-device
          @click="openDevice"
        />
      </div>
    </section>

    <section data-xray-links>
      <h3
        class="mb-1 text-xs font-bold tracking-[0.09em] text-dimmed uppercase"
      >
        {{ t("xray.room.side.links", { area: area.name }) }}
      </h3>
      <p v-if="room.doors.length === 0" class="py-2 text-[13px] text-muted">
        {{ t("xray.room.side.no_links") }}
      </p>
      <ul v-else class="divide-y divide-default">
        <li
          v-for="(door, index) in room.doors"
          :key="door.area ?? ''"
          :data-xray-link="door.area ?? ''"
        >
          <RouterLink
            :to="routeOf(door.area)"
            class="group flex items-start gap-3 rounded-md py-3 hover:bg-elevated/50"
          >
            <span
              class="grid size-7.5 shrink-0 place-items-center rounded-lg bg-elevated text-muted"
            >
              <XrayIcon :name="doorIcons[index] ?? ''" class="size-4" />
            </span>
            <span class="min-w-0 flex-1 text-[13px] leading-snug">
              <strong class="block font-semibold text-highlighted">
                {{
                  [names.area(door.area), names.floorOf(door.area)]
                    .filter(Boolean)
                    .join(", ")
                }}
              </strong>
              <span class="text-muted">{{ doorWords[index] }}</span>
            </span>
            <UIcon
              name="i-mdi-chevron-right"
              class="mt-2 size-4 shrink-0 text-dimmed group-hover:text-default"
            />
          </RouterLink>
        </li>
      </ul>
    </section>

    <section v-if="isAdmin && place" data-xray-outside>
      <h3
        class="mb-1 text-xs font-bold tracking-[0.09em] text-dimmed uppercase"
      >
        {{ t("xray.room.side.outside.title") }}
      </h3>
      <div class="flex items-start gap-3 py-2">
        <div class="min-w-0 flex-1 text-[13px] leading-snug">
          <label
            for="spook-xray-outside"
            class="block font-semibold text-highlighted"
          >
            {{ t("xray.room.side.outside.name") }}
          </label>
          <span
            id="spook-xray-outside-why"
            class="text-muted"
            data-xray-outside-why
          >
            {{
              byFloor
                ? t("xray.room.side.outside.by_floor")
                : t("xray.room.side.outside.description")
            }}
          </span>
        </div>
        <USwitch
          id="spook-xray-outside"
          :model-value="outside"
          :loading="saving"
          loading-icon="i-mdi-loading"
          :disabled="byFloor || saving"
          aria-describedby="spook-xray-outside-why"
          class="mt-0.5"
          @update:model-value="markOutside"
        />
      </div>
    </section>

    <p
      v-for="note in notes"
      :key="note.key"
      class="border-t border-default pt-4 text-[12px] text-dimmed"
      :data-xray-note="note.key"
    >
      {{ note.text }}
    </p>
  </aside>
</template>
