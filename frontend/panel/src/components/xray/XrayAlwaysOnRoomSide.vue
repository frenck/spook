<script setup lang="ts">
/**
 * Beside one room through Always on, in words: what it never goes below,
 * the biggest one in it, and its devices the way the whole home lists
 * them. Facts only: I cannot see what is behind a plug, so the person says
 * what belongs on, on the device's own page.
 */
import { computed } from "vue";
import { areaIcon } from "../../area-icons";
import { useStrings } from "../../composables/strings";
import { useHass } from "../../hass";
import {
  devicesIn,
  type AlwaysOnHome,
  type AlwaysOnRoom,
} from "../../xray-always-on";
import { kwhADayText, roomGhost, wattsOf } from "../../xray-always-on-words";
import SpookGhost from "../SpookGhost.vue";
import XrayAlwaysOnDevices from "./XrayAlwaysOnDevices.vue";
import XrayIcon from "./XrayIcon.vue";

const props = defineProps<{
  reading: AlwaysOnHome;
  room: AlwaysOnRoom;
  area: { id: string; name: string; icon: string | null };
  floor: string | undefined;
}>();

const t = useStrings();
const hass = useHass();

const language = computed(() => hass.value.language || "en");

const amount = computed(() =>
  props.room.room.counted && props.room.watts !== null
    ? {
        ...wattsOf(props.room.watts, language.value),
        kwh: kwhADayText(props.room.kwhADay ?? 0, language.value, t),
      }
    : undefined,
);

const ghost = computed(() =>
  roomGhost(
    props.room,
    devicesIn([...props.reading.devices.values()], props.area.id),
    language.value,
    t,
  ),
);
</script>

<template>
  <aside class="flex flex-col gap-6 p-5 sm:p-6" data-xray-always-on-room-side>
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
      <p class="text-[13.5px] text-muted">
        {{
          t("xray.energy.always_on.room.lead", {
            measured: room.room.measuring.size,
            devices: room.room.devices,
          })
        }}
      </p>
      <p
        v-if="amount"
        class="mt-2 flex flex-wrap items-baseline gap-x-2"
        data-xray-always-on-room-total
      >
        <span
          class="font-display text-[40px] leading-none font-bold text-(--xray-always) tabular-nums"
        >
          {{ amount.number }} {{ amount.unit }}
        </span>
        <span class="text-[14px] text-muted">
          {{ t("xray.energy.always_on.room.value", { kwh: amount.kwh }) }}
        </span>
      </p>
      <p
        v-if="room.partMissing"
        class="flex items-start gap-1.5 text-[12.5px] leading-snug text-warning"
        data-xray-always-on-part-missing
      >
        <UIcon
          name="i-mdi-help-circle-outline"
          class="mt-px size-3.5 shrink-0"
          aria-hidden="true"
        />
        {{ t("xray.energy.always_on.room.part_missing_text") }}
      </p>
    </header>

    <div
      class="flex items-center gap-3.5 rounded-xl border border-default bg-muted p-4"
      data-xray-always-on-say
    >
      <SpookGhost :light="!hass.themes.darkMode" mood="happy" :size="58" />
      <p class="text-[13.5px] leading-snug text-default">{{ ghost }}</p>
    </div>

    <XrayAlwaysOnDevices :reading="reading" :area-id="area.id" />
  </aside>
</template>
