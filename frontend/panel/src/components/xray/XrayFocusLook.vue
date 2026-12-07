<script setup lang="ts">
/**
 * On the page of one device: what wants a look about it, with every
 * reason, and the repairs that name it. Nothing at all when nothing does:
 * the page already says how it is.
 *
 * Asks Problems for the room the device is drawn in, and follows it the
 * way that room's page does. A twin reads as its leader, the way Rooms and
 * Problems draw it. Only shows: a repair leads to Home Assistant's repairs
 * page.
 */
import type { XrayProblemRepair } from "@spook/shared/websocket/xray-problems";
import { computed } from "vue";
import { useStrings } from "../../composables/strings";
import { useXrayRoomProblems } from "../../composables/xray-problems";
import { navigateInHomeAssistant, useHass } from "../../hass";
import { momentWords } from "../../xray-focus-words";
import {
  deviceSentences,
  lookIcon,
  repairBy,
  repairTitle,
} from "../../xray-problems";

const props = defineProps<{
  /** The device that stands for its twins. */
  leader: string;
  /** The room it is drawn in, null for no room yet. */
  area: string | null;
}>();
const t = useStrings();
const hass = useHass();
const { problems } = useXrayRoomProblems(props.area);

// Where every repair is: Home Assistant opens no single one by address.
const REPAIRS_PATH = "/config/repairs";

const when = (at: string) => momentWords(at, hass.value);
const entityName = (id: string) =>
  (hass.value.states[id]?.attributes.friendly_name as string | undefined) ?? id;

const device = computed(() => problems.value?.devices[props.leader]);
const sentences = computed(() =>
  device.value ? deviceSentences(device.value, when, entityName, t) : [],
);

const repairs = computed(() =>
  Object.entries(problems.value?.repairs ?? {})
    .filter(([, repair]: [string, XrayProblemRepair]) =>
      repair.devices.includes(props.leader),
    )
    .map(([key, repair]) => ({
      key,
      repair,
      title: repairTitle(hass.value, repair),
      by: repairBy(hass.value, repair, t),
    })),
);

const openRepairs = (event: MouseEvent) => {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) {
    return;
  }
  if (navigateInHomeAssistant(REPAIRS_PATH)) {
    event.preventDefault();
  }
};
</script>

<template>
  <section
    v-if="device || repairs.length > 0"
    class="flex flex-col gap-2"
    data-xray-focus-look
  >
    <h3 class="xray-look-head">{{ t("xray.focus.look.title") }}</h3>
    <ul class="divide-y divide-default">
      <li
        v-if="device"
        class="xray-look-row"
        :data-xray-focus-look-device="device.mark"
      >
        <span class="xray-look-row-icon" :data-kind="device.mark">
          <UIcon :name="lookIcon({ kind: device.mark, spook: false })" />
        </span>
        <span class="min-w-0 flex-1">
          <span
            v-for="sentence in sentences"
            :key="sentence"
            class="block text-sm text-default"
          >
            {{ sentence }}
          </span>
        </span>
      </li>
      <li v-for="item in repairs" :key="item.key">
        <a
          :href="REPAIRS_PATH"
          class="xray-look-row"
          data-xray-focus-look-repair
          @click="openRepairs"
        >
          <span class="xray-look-row-icon" data-kind="repair">
            <UIcon
              :name="lookIcon({ kind: 'repair', spook: item.repair.spook })"
            />
          </span>
          <span class="min-w-0 flex-1">
            <b class="block text-sm font-semibold text-highlighted">
              {{ item.title }}
            </b>
            <span class="block text-sm text-muted">{{ item.by }}.</span>
          </span>
          <UIcon name="i-mdi-open-in-new" class="size-4 shrink-0" />
        </a>
      </li>
    </ul>
  </section>
</template>
