<script setup lang="ts">
/**
 * Beside one room through the Energy lens, in words: what it uses, now or
 * today, what stands out, what is measured and what nothing adds up, and
 * what is counted once, where. Facts only: I say what I see, not what to
 * do about it.
 *
 * On a phone the devices go in rows between what the room uses and the
 * notes: the default slot.
 */
import { computed } from "vue";
import { useRoute } from "vue-router";
import { areaIcon } from "../../area-icons";
import { useStrings } from "../../composables/strings";
import { keptQuery } from "../../composables/xray-lens";
import { navigateInHomeAssistant, useHass } from "../../hass";
import { deviceIconOf } from "../../xray-area-icons";
import type { EnergyDevice, EnergyRoomReading } from "../../xray-energy-room";
import {
  onceSentences,
  roomGhost,
  type AreaName,
} from "../../xray-energy-room-words";
import { amountOf, amountText, shareSentence } from "../../xray-energy-words";
import { focusPath } from "../../xray-focus";
import SpookGhost from "../SpookGhost.vue";
import XrayIcon from "./XrayIcon.vue";

const props = defineProps<{
  reading: EnergyRoomReading;
  area: { id: string; name: string; icon: string | null };
  floor: string | undefined;
  areaName: AreaName;
}>();
const t = useStrings();
const route = useRoute();
const hass = useHass();

// Where the energy settings are, in Home Assistant.
const ENERGY_PATH = "/config/energy";

const language = computed(() => hass.value.language || "en");
const when = computed(() => props.reading.when);
const room = computed(() => props.reading.room);

const devicesLine = computed(() =>
  t("xray.energy.room.side.devices", {
    devices: props.reading.count,
    // What the Measured list shows, so the two say the same.
    counted: props.reading.devices.filter((device) => device.role === "counted")
      .length,
  }),
);

const amount = computed(() =>
  room.value.counted && room.value.value !== null
    ? amountOf(room.value.value, when.value, language.value)
    : undefined,
);
const share = computed(() => shareSentence(room.value, when.value, t));
const ghost = computed(() => roomGhost(props.reading, language.value, t));

const rowOf = (device: EnergyDevice) => {
  if (device.energyOnly) {
    return t("xray.energy.room.tile.energy_only");
  }
  if (device.value === null) {
    return t(`xray.energy.room.tile.unknown_${when.value}`);
  }
  const value = amountText(device.value, when.value, language.value);
  const row = device.atLeast
    ? t(`xray.energy.room.side.row_at_least_${when.value}`, { value })
    : t(`xray.energy.room.side.row_${when.value}`, { value });
  // What a power sensor the settings leave out reads: said as such.
  return device.reads
    ? `${row}, ${t("xray.energy.room.tile.power_not_counted")}`
    : row;
};

const byValue = (first: EnergyDevice, second: EnergyDevice) =>
  (second.value ?? -1) - (first.value ?? -1) ||
  first.tile.name.localeCompare(second.tile.name);

const measured = computed(() =>
  props.reading.devices
    .filter((device) => device.role === "counted")
    .sort(byValue),
);

const notCounted = computed(() => {
  const roomValue =
    room.value.counted && room.value.value !== null
      ? amountText(room.value.value, when.value, language.value)
      : undefined;
  const note = roomValue
    ? t("xray.energy.room.side.not_in", { value: roomValue })
    : t("xray.energy.room.side.not_in_room");
  return props.reading.devices
    .filter((device) => device.role === "not_counted")
    .sort(byValue)
    .map((device) => ({ device, note }));
});

const once = computed(() =>
  onceSentences(props.reading, props.areaName, language.value, t),
);

const linkOf = (device: EnergyDevice) => ({
  path: focusPath(device.tile.id),
  query: keptQuery(route.query),
});

const iconOf = (device: EnergyDevice) =>
  deviceIconOf({
    kind: device.tile.kind,
    domain: device.tile.device.domain,
    icon: device.tile.device.icon,
  });

const openEnergy = (event: MouseEvent) => {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) {
    return;
  }
  if (navigateInHomeAssistant(ENERGY_PATH)) {
    event.preventDefault();
  }
};
</script>

<template>
  <aside class="flex flex-col gap-6 p-5 sm:p-6" data-xray-energy-room-side>
    <header class="flex flex-col gap-1.5">
      <span
        v-if="floor"
        class="flex items-center gap-1.5 self-start rounded-full border border-default px-2.5 py-0.5 text-[12px] font-medium text-muted"
      >
        <UIcon name="i-mdi-layers-outline" class="size-3.5" />
        {{ floor }}
      </span>
      <h2
        class="flex items-center gap-2 font-display text-2xl font-bold text-highlighted"
      >
        <XrayIcon
          :name="areaIcon(area.icon)"
          class="size-6 shrink-0 text-muted"
        />
        {{ area.name }}
      </h2>
      <p class="text-[13.5px] text-muted">{{ devicesLine }}</p>
      <p
        v-if="amount"
        class="mt-2 flex flex-wrap items-baseline gap-x-2"
        data-xray-energy-room-total
      >
        <small v-if="room.atLeast" class="text-[15px] font-medium text-muted">
          {{ t("xray.energy.at_least") }}
        </small>
        <span
          class="font-display text-[40px] leading-none font-bold text-highlighted tabular-nums"
        >
          {{ amount.number }} {{ amount.unit }}
        </span>
        <span class="text-[14px] text-muted">
          {{
            when === "now"
              ? t("xray.energy.room.side.now")
              : t("xray.energy.room.side.so_far")
          }}
        </span>
      </p>
      <p
        v-if="share"
        class="text-[13px] text-muted"
        data-xray-energy-room-share
      >
        {{ share }}
      </p>
    </header>

    <div
      v-if="ghost"
      class="flex items-center gap-3.5 rounded-xl border border-default bg-muted p-4"
      data-xray-energy-say
    >
      <SpookGhost :light="!hass.themes.darkMode" mood="happy" :size="58" />
      <p class="text-[13.5px] leading-snug text-default">{{ ghost }}</p>
    </div>

    <slot />

    <!-- On a phone, the rows say this already. -->
    <section v-if="measured.length > 0" class="max-lg:hidden">
      <h3
        class="mb-1 flex justify-between text-[13px] font-semibold text-highlighted"
      >
        {{ t("xray.energy.room.side.measured") }}
        <span class="font-normal text-muted">{{ measured.length }}</span>
      </h3>
      <ul class="divide-y divide-default">
        <li
          v-for="device in measured"
          :key="device.tile.id"
          data-xray-energy-measured
        >
          <RouterLink
            :to="linkOf(device)"
            class="group flex items-center gap-3 py-2.5 focus-visible:outline-2 focus-visible:outline-primary"
          >
            <span
              class="grid size-7.5 shrink-0 place-items-center rounded-lg bg-elevated text-muted"
              aria-hidden="true"
            >
              <UIcon :name="iconOf(device)" class="size-4" />
            </span>
            <span class="min-w-0 flex-1 text-[13px] leading-snug">
              <strong class="block font-semibold text-highlighted">
                {{ device.tile.name }}
              </strong>
              <span :class="device.missing ? 'text-warning' : 'text-muted'">
                {{ rowOf(device) }}
              </span>
            </span>
            <UIcon
              name="i-mdi-chevron-right"
              class="size-4 shrink-0 text-dimmed group-hover:text-default"
            />
          </RouterLink>
        </li>
      </ul>
    </section>

    <section v-if="notCounted.length > 0" class="max-lg:hidden">
      <h3
        class="mb-1 flex justify-between text-[13px] font-semibold text-highlighted"
      >
        {{ t("xray.energy.room.side.not_counted_title") }}
        <span class="font-normal text-muted">{{ notCounted.length }}</span>
      </h3>
      <ul class="divide-y divide-default">
        <li
          v-for="{ device, note } in notCounted"
          :key="device.tile.id"
          data-xray-energy-room-not-counted
        >
          <RouterLink
            :to="linkOf(device)"
            class="group flex items-center gap-3 py-2.5 focus-visible:outline-2 focus-visible:outline-primary"
          >
            <span
              class="grid size-7.5 shrink-0 place-items-center rounded-lg border border-dashed border-accented text-muted"
              aria-hidden="true"
            >
              <UIcon :name="iconOf(device)" class="size-4" />
            </span>
            <span class="min-w-0 flex-1 text-[13px] leading-snug">
              <strong class="block font-semibold text-highlighted">
                {{ device.tile.name }}
              </strong>
              <span class="text-muted">
                {{ device.value === null ? note : `${rowOf(device)}. ${note}` }}
              </span>
            </span>
            <UIcon
              name="i-mdi-chevron-right"
              class="size-4 shrink-0 text-dimmed group-hover:text-default"
            />
          </RouterLink>
        </li>
      </ul>
    </section>

    <UButton
      :href="ENERGY_PATH"
      external
      icon="i-mdi-open-in-new"
      color="neutral"
      variant="outline"
      class="self-start"
      :label="t('xray.energy.room.side.settings')"
      data-xray-energy-settings
      @click="openEnergy"
    />

    <p
      v-if="once.length > 0"
      class="rounded-xl border border-dashed border-accented px-4 py-3 text-[12.5px] leading-snug text-muted"
      data-xray-energy-once
    >
      <strong class="font-semibold text-highlighted">
        {{ t("xray.energy.room.side.once_title") }}
      </strong>
      {{ once.join(" ") }}
    </p>
  </aside>
</template>
