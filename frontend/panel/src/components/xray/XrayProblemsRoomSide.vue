<script setup lang="ts">
/**
 * Beside one room through the Problems lens: every device in it that wants
 * a look, with every reason, then the repairs that sit here and why they
 * do, then how much is fine.
 *
 * Only shows. A repair leads to Home Assistant's repairs page, where it is
 * fixed or ignored. A repair on the floor itself is not about this room,
 * and is not here: the whole home shows it beside the floor's name.
 */
import type { XrayOverview } from "@spook/shared/websocket/xray-overview";
import type {
  XrayProblemRepair,
  XrayProblems,
} from "@spook/shared/websocket/xray-problems";
import { computed } from "vue";
import { useStrings } from "../../composables/strings";
import { repairKey } from "../../composables/xray-from-repair";
import { navigateInHomeAssistant, useHass } from "../../hass";
import { momentWords } from "../../xray-focus-words";
import {
  deviceSentences,
  lookIcon,
  repairBy,
  repairTitle,
  sortedDevices,
} from "../../xray-problems";
import XrayFromRepairSide from "./XrayFromRepairSide.vue";

const props = defineProps<{
  problems: XrayProblems;
  area: { id: string; name: string };
  overview: XrayOverview;
  /** The repair the page was opened from. */
  fromRepair?: XrayProblemRepair;
}>();
const t = useStrings();
const hass = useHass();

// Where every repair is, fixed or ignored: Home Assistant opens no single
// one by address.
const REPAIRS_PATH = "/config/repairs";

const when = (at: string) => momentWords(at, hass.value);

/** An entity or a device by its name, else its ID: what a repair names. */
const nameOf = (id: string) =>
  (hass.value.states[id]?.attributes.friendly_name as string | undefined) ??
  hass.value.devices?.[id]?.name_by_user ??
  hass.value.devices?.[id]?.name ??
  id;

const place = computed(() =>
  props.problems.places.find((each) => each.area === props.area.id),
);

const devices = computed(() =>
  sortedDevices(props.problems, place.value?.devices ?? []).map(
    ([id, device]) => ({
      id,
      device,
      sentences: deviceSentences(device, when, nameOf, t),
    }),
  ),
);

/** Why a repair sits here: what it is about, or what it names. */
const whyOf = (repair: XrayProblemRepair): string => {
  if (repair.placed_by === "owner") {
    return t("xray.look.room.owner");
  }
  const here = repair.devices
    .map((id) => props.problems.devices[id]?.name)
    .filter((name): name is string => name !== undefined);
  const names = here.length > 0 ? here : repair.names.map(nameOf);
  // Placed by an area it targets, it names nothing in the room by itself.
  return names.length > 0
    ? t("xray.look.room.named", { names: names.join(", ") })
    : t("xray.look.room.owner");
};

// The repair the page was opened from: first, and marked.
const cameFrom = computed(() =>
  props.fromRepair ? repairKey(props.fromRepair) : null,
);
const repairs = computed(() =>
  (place.value?.repairs ?? [])
    .map((key) => [key, props.problems.repairs[key]] as const)
    .filter(
      (entry): entry is readonly [string, XrayProblemRepair] =>
        entry[1] !== undefined,
    )
    .map(([key, repair]) => ({
      key,
      repair,
      title: repairTitle(hass.value, repair),
      by: repairBy(hass.value, repair, t),
      why: whyOf(repair),
      gone:
        repair.gone.length > 0
          ? t("xray.look.room.gone", { names: repair.gone.join(", ") })
          : undefined,
    }))
    .sort(
      (one, other) =>
        Number(other.key === cameFrom.value) -
        Number(one.key === cameFrom.value),
    ),
);

const nothing = computed(
  () => devices.value.length === 0 && repairs.value.length === 0,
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
  <aside class="flex flex-col gap-6 p-5" data-xray-look-room-side>
    <div>
      <h2 class="font-display text-xl font-bold text-highlighted">
        {{ area.name }}
      </h2>
      <p
        v-if="nothing"
        class="mt-1 text-sm text-default"
        data-xray-look-nothing
      >
        {{ t("xray.look.room.nothing", { area: area.name }) }}
      </p>
      <p v-else-if="place" class="mt-1 text-sm text-muted">
        {{
          t("xray.look.room.summary", {
            count: place.devices.length,
            total: place.total,
          })
        }}
      </p>
    </div>

    <XrayFromRepairSide v-if="fromRepair" :repair="fromRepair" />

    <section v-if="devices.length > 0" data-xray-look-section="devices">
      <h3 class="xray-look-head">
        {{ t("xray.look.room.devices") }}
        <span>{{ devices.length }}</span>
      </h3>
      <ul class="divide-y divide-default">
        <li
          v-for="item in devices"
          :key="item.id"
          class="xray-look-row"
          :data-xray-look-device="item.id"
        >
          <span class="xray-look-row-icon" :data-kind="item.device.mark">
            <UIcon :name="lookIcon({ kind: item.device.mark, spook: false })" />
          </span>
          <span class="min-w-0 flex-1">
            <b class="block text-sm font-semibold text-highlighted">
              {{ item.device.name }}
            </b>
            <span
              v-for="sentence in item.sentences"
              :key="sentence"
              class="block text-sm text-muted"
            >
              {{ sentence }}
            </span>
          </span>
        </li>
      </ul>
    </section>

    <section v-if="repairs.length > 0" data-xray-look-section="repairs">
      <h3 class="xray-look-head">
        {{ t("xray.look.side.repairs") }}
        <span>{{ repairs.length }}</span>
      </h3>
      <ul class="divide-y divide-default">
        <li v-for="item in repairs" :key="item.key">
          <a
            :href="REPAIRS_PATH"
            class="xray-look-row"
            :data-came-from="item.key === cameFrom || undefined"
            data-xray-look-repair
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
              <span class="block text-sm text-muted">{{ item.why }}</span>
              <span v-if="item.gone" class="block text-sm text-muted">
                {{ item.gone }}
              </span>
            </span>
            <UIcon name="i-mdi-open-in-new" class="size-4 shrink-0" />
          </a>
        </li>
      </ul>
    </section>

    <p v-if="place && !nothing" class="text-sm text-muted">
      {{ t("xray.look.room.fine", { count: place.fine }) }}
    </p>

    <p
      v-if="!nothing && !fromRepair"
      class="rounded-lg border border-dashed border-default p-3 text-sm text-muted"
    >
      <b class="text-default">{{ t("xray.look.side.only_show") }}</b>
      {{ t("xray.look.side.only_show_text") }}
    </p>
  </aside>
</template>
