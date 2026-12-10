<script setup lang="ts">
/**
 * Beside a room under the What uses it lens, with one of its devices
 * picked: what uses that device, in the words of its own page. Keyed by the
 * device, so picking another asks for that one from the start.
 *
 * The way home is the device's walk home under Rooms, like on its page.
 * Closing it goes back to the room.
 */
import { computed, watch } from "vue";
import { useRoute } from "vue-router";
import { useStrings } from "../../composables/strings";
import { FROM_REPAIR } from "../../composables/xray-from-repair";
import { useXrayImpact } from "../../composables/xray-impact";
import { keptQuery } from "../../composables/xray-lens";
import { useHass } from "../../hass";
import { focusPath } from "../../xray-focus";
import { readImpact, type ImpactReading } from "../../xray-impact";
import SpookGhost from "../SpookGhost.vue";
import XrayImpactSide from "./XrayImpactSide.vue";
import XrayProblem from "./XrayProblem.vue";

const props = defineProps<{
  deviceId: string;
  name: string;
  /** Where it is, in words: its room, and its floor when it has one. */
  where: string;
}>();
const emit = defineEmits<{
  close: [];
  /** What it read, so the room's strip says the same first words. */
  read: [reading: ImpactReading | undefined];
}>();
const t = useStrings();
const hass = useHass();
const route = useRoute();
const { impact, problem, retrying, retry } = useXrayImpact(props.deviceId);

const reading = computed(() =>
  impact.value ? readImpact(impact.value) : undefined,
);
watch(reading, (read) => emit("read", read), { immediate: true });

// The same device under Rooms, as the device page leads: only the lens
// changes, so the repair the room was opened from stays.
const wayHome = computed(() => {
  const query = keptQuery(route.query);
  delete query.lens;
  const repair = route.query[FROM_REPAIR];
  if (typeof repair === "string") {
    query[FROM_REPAIR] = repair;
  }
  return { path: focusPath(props.deviceId), query };
});

const devicePage = computed(
  () => `/config/devices/device/${encodeURIComponent(props.deviceId)}`,
);
</script>

<template>
  <!-- One element across loading, failure and the answer: the strip's link
       focuses it, and focus stays when what is inside changes. -->
  <div class="outline-none" tabindex="-1" data-xray-uses-room-device>
    <XrayImpactSide
      v-if="reading"
      :reading="reading"
      :name="name"
      :where="where"
      :way-home="wayHome"
      :device-page="devicePage"
      closable
      @close="emit('close')"
    />
    <aside v-else class="flex flex-col gap-6 p-5 sm:p-6">
      <XrayProblem
        v-if="problem"
        :problem="problem"
        :retrying="retrying"
        @retry="retry"
      />
      <div
        v-else
        class="flex flex-col items-center gap-4 py-10 text-center"
        role="status"
        data-xray-loading
      >
        <SpookGhost :light="!hass.themes.darkMode" mood="looking" :size="58" />
        <p class="text-sm text-muted">{{ t("xray.loading") }}</p>
      </div>
    </aside>
  </div>
</template>
