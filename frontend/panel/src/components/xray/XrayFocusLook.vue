<script setup lang="ts">
/**
 * On the page of one device: what wants a look about it, with every
 * reason, and the repairs that name it. Nothing at all when nothing does:
 * the page already says how it is.
 *
 * From the whole home, which the page follows for it: a repair that names
 * the device can sit in another room, by an entity of its own there. A twin
 * reads as its leader, the way Rooms and Problems draw it. The repair the
 * page was opened from comes first, and says so. A read that failed says
 * so, with the way to try again: never quiet, as if nothing wants a look.
 * Only shows: a repair leads to Home Assistant's repairs page.
 */
import type {
  XrayProblemRepair,
  XrayProblems,
} from "@spook/shared/websocket/xray-problems";
import { computed } from "vue";
import { useStrings } from "../../composables/strings";
import type { RulesProblem } from "../../composables/rules";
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
  /** What wants a look in the whole home, undefined until it answered. */
  problems: XrayProblems | null | undefined;
  /** Why it could not be read, if it could not. */
  problem?: RulesProblem;
  /** A retry is under way. */
  retrying: boolean;
  /** The repair the page was opened from, by its key. */
  cameFrom?: string | null;
}>();
const emit = defineEmits<{ retry: [] }>();
const t = useStrings();
const hass = useHass();

// Where every repair is: Home Assistant opens no single one by address.
const REPAIRS_PATH = "/config/repairs";

const when = (at: string) => momentWords(at, hass.value);
const entityName = (id: string) =>
  (hass.value.states[id]?.attributes.friendly_name as string | undefined) ?? id;

const device = computed(() => props.problems?.devices[props.leader]);
const sentences = computed(() =>
  device.value ? deviceSentences(device.value, when, entityName, t) : [],
);

const repairs = computed(() =>
  Object.entries(props.problems?.repairs ?? {})
    .filter(([, repair]: [string, XrayProblemRepair]) =>
      repair.devices.includes(props.leader),
    )
    .map(([key, repair]) => ({
      key,
      repair,
      title: repairTitle(hass.value, repair),
      by: repairBy(hass.value, repair, t),
    }))
    .sort(
      (one, other) =>
        Number(other.key === props.cameFrom) -
        Number(one.key === props.cameFrom),
    ),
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
  <div
    v-if="problem === 'failed'"
    class="flex flex-wrap items-center gap-3"
    data-xray-focus-look-problem
  >
    <p role="status" class="min-w-0 flex-1 text-[13px] text-muted">
      {{ t("xray.focus.look.failed") }}
    </p>
    <UButton
      color="neutral"
      variant="outline"
      size="sm"
      :icon="retrying ? 'i-mdi-loading' : 'i-mdi-refresh'"
      :ui="{ leadingIcon: retrying ? 'animate-spin' : '' }"
      :aria-disabled="retrying"
      data-xray-retry
      @click="retrying || emit('retry')"
    >
      {{ t("xray.try_again") }}
    </UButton>
  </div>
  <section
    v-else-if="device || repairs.length > 0"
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
          :data-came-from="item.key === cameFrom || undefined"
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
            <span
              v-if="item.key === cameFrom"
              class="xray-came-from-note"
              data-xray-came-from-note
            >
              <UIcon name="i-mdi-map-marker" class="size-3.5" />
              {{ t("xray.from_repair.this_one") }}
            </span>
            <span class="block text-sm text-muted">{{ item.by }}.</span>
          </span>
          <UIcon name="i-mdi-open-in-new" class="size-4 shrink-0" />
        </a>
      </li>
    </ul>
  </section>
</template>
