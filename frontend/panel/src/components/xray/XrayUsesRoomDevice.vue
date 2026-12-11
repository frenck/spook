<script setup lang="ts">
/**
 * Beside a room under the What uses it lens, with one of its devices
 * picked: what uses that device, in the words of its own page. A device
 * with something behind it says what leans on that, as its page does. A
 * hub places use itself also says how many of those lean on it through a
 * device behind it: its tile has room for its own use only.
 * Keyed by the device, so picking another asks for that one from the start.
 *
 * The way home is the device's walk home under Rooms, like on its page.
 * Closing it goes back to the room.
 */
import type { XrayOverview } from "@spook/shared/websocket/xray-overview";
import { computed, watch } from "vue";
import { useRoute } from "vue-router";
import { useStrings } from "../../composables/strings";
import { FROM_REPAIR } from "../../composables/xray-from-repair";
import { useXrayImpact } from "../../composables/xray-impact";
import { keptQuery } from "../../composables/xray-lens";
import { useHass } from "../../hass";
import { focusPath } from "../../xray-focus";
import { hasBehind, readHub } from "../../xray-hub";
import { hubGhostSentence } from "../../xray-hub-words";
import { readImpact } from "../../xray-impact";
import { deviceGhostSentence } from "../../xray-impact-words";
import SpookGhost from "../SpookGhost.vue";
import XrayHubSide from "./XrayHubSide.vue";
import XrayImpactSide from "./XrayImpactSide.vue";
import XrayProblem from "./XrayProblem.vue";

const props = defineProps<{
  deviceId: string;
  name: string;
  /** Where it is, in words: its room, and its floor when it has one. */
  where: string;
  /** Its network, like Zigbee. */
  network?: string;
  /** A hub whose tile counts its own use, with places behind it too. */
  ownUse?: boolean;
  overview: XrayOverview;
}>();
const emit = defineEmits<{
  close: [];
  /** Its first words, so the room's strip says the same. */
  says: [words: string | undefined];
}>();
const t = useStrings();
const hass = useHass();
const route = useRoute();
const { impact, problem, retrying, retry } = useXrayImpact(props.deviceId);

const reading = computed(() =>
  impact.value ? readImpact(impact.value) : undefined,
);
// The same answer, read another way, as on the device's page.
const hub = computed(() =>
  impact.value && hasBehind(impact.value)
    ? readHub(impact.value, props.overview)
    : undefined,
);

const says = computed(() => {
  if (hub.value) {
    return hubGhostSentence(hub.value, props.name, t);
  }
  return reading.value
    ? deviceGhostSentence(reading.value, hass.value.language || "en", t)
    : undefined;
});
watch(says, (words) => emit("says", words), { immediate: true });

// Counted from the answer the total above comes from, so the two never
// disagree while one of them is still being asked again.
const behindOf = computed(() =>
  props.ownUse && hub.value
    ? new Set(
        hub.value.groups.flatMap(({ rows }) =>
          rows.map(({ kind, place }) => `${kind}:${place.id}`),
        ),
      ).size
    : 0,
);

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
    <XrayHubSide
      v-if="hub"
      :reading="hub"
      :name="name"
      :where="where"
      :network="network"
      :way-home="wayHome"
      :device-page="devicePage"
      closable
      @close="emit('close')"
    >
      <template v-if="behindOf" #after-say>
        <p class="-mt-3 text-sm text-default" data-xray-uses-room-device-behind>
          {{ t("xray.uses.room.device.behind_of", { count: behindOf }) }}
        </p>
      </template>
    </XrayHubSide>
    <XrayImpactSide
      v-else-if="reading"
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
