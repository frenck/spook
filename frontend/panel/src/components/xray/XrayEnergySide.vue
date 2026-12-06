<script setup lang="ts">
/**
 * Beside the Energy lens, in words: what the home uses, how much of it the
 * meters place, where it comes from, and who uses the most. Then what is
 * not on the energy dashboard. The numbers count what the energy settings
 * count, each meter once, so they say what the energy dashboard says.
 *
 * Without energy settings, nothing is added up: it says what it found, and
 * how to set them up in Home Assistant.
 */
import type { XrayEnergy } from "@spook/shared/websocket/xray-energy";
import { computed } from "vue";
import { useRoute } from "vue-router";
import { useStrings } from "../../composables/strings";
import { navigateInHomeAssistant, useHass } from "../../hass";
import {
  HOME_SOLAR_PANEL_ICON,
  POWER_SLEEP_OFF_ICON,
  SMART_PLUG_ICON,
  type Icon,
} from "../../spook-icons";
import { focusPath } from "../../xray-focus";
import type { EnergyFrom, EnergyHome } from "../../xray-energy-home";
import {
  amountText,
  ghostSentence,
  missingNames,
  sourceName,
} from "../../xray-energy-words";
import SpookGhost from "../SpookGhost.vue";
import XrayEnergyTotal from "./XrayEnergyTotal.vue";

const props = defineProps<{
  reading: EnergyHome;
  energy: XrayEnergy;
  /** When the states were read, for Now. */
  at: Date;
  /** Beside the list: the same words, a card of its own. */
  inList?: boolean;
  /** On a phone, a card above the rooms says what the home uses. */
  totalAbove?: boolean;
}>();
const t = useStrings();
const hass = useHass();
const route = useRoute();

// Where the energy settings are, in Home Assistant.
const ENERGY_PATH = "/config/energy";

const language = computed(() => hass.value.language || "en");
const when = computed(() => props.reading.when);

const ghost = computed(() =>
  props.reading.setUp
    ? ghostSentence(props.reading, t)
    : t("xray.energy.side.say_not_set_up"),
);

// Meters in no room, on no device either: the picture has no No room yet
// corner for them, so their number is said here. Beside the list, their
// row says it.
const noRoom = computed(() => {
  const room = props.reading.rooms.get(null);
  if (props.inList || !room?.counted || room.devices > 0) {
    return undefined;
  }
  if (room.value === null) {
    return t(`xray.energy.tile.unknown_${when.value}`);
  }
  const value = amountText(room.value, when.value, language.value);
  return room.atLeast
    ? t("xray.energy.side.no_room_at_least", { value })
    : t("xray.energy.side.no_room", { value });
});

// Today, what went to things that are always on: only with a number. The
// way there keeps the view and the lens.
const alwaysOnToday = computed(() => {
  const { alwaysOnKwh, home } = props.reading;
  if (when.value !== "today" || alwaysOnKwh === null) {
    return undefined;
  }
  const kwh = amountText(alwaysOnKwh, "today", language.value);
  return {
    text:
      home === null
        ? t("xray.energy.always_on.today_line_no_total", { kwh })
        : t("xray.energy.always_on.today_line", {
            kwh,
            total: amountText(home, "today", language.value),
          }),
    to: { query: { ...route.query, energy: "always_on" } },
  };
});

const missing = computed(() =>
  missingNames(props.reading.homeMissing, props.energy.sources, t),
);

const SOURCE_ICONS: Record<EnergyFrom["type"], Icon> = {
  grid: "i-mdi-transmission-tower",
  solar: HOME_SOLAR_PANEL_ICON,
  battery: "i-mdi-home-battery-outline",
  home: "i-mdi-home-lightning-bolt-outline",
};

const sources = computed(() =>
  props.reading.from.map((source) => {
    const value = source.value;
    let detail: string;
    if (value === null) {
      detail = t("xray.energy.side.from_missing");
    } else if (source.type === "grid") {
      detail =
        value < 0
          ? t("xray.energy.side.from_grid_out")
          : t("xray.energy.side.from_grid_in");
    } else if (source.type === "battery") {
      detail =
        value < 0
          ? t("xray.energy.side.from_battery_in")
          : t("xray.energy.side.from_battery_out");
    } else {
      detail = t(`xray.energy.side.from_${source.type}`);
    }
    return {
      ...source,
      icon: SOURCE_ICONS[source.type],
      title: sourceName(source, t),
      detail,
      amount:
        value === null
          ? undefined
          : amountText(Math.abs(value), "now", language.value),
    };
  }),
);

const most = computed(() =>
  props.reading.most.map((user) => ({
    ...user,
    title: user.area
      ? t("xray.energy.side.most_in", { device: user.name, area: user.area })
      : user.name,
    amount: user.atLeast
      ? t("xray.energy.side.most_at_least", {
          value: amountText(user.value, when.value, language.value),
        })
      : amountText(user.value, when.value, language.value),
  })),
);

const notCounted = computed(() => {
  // Without energy settings, every sensor of the kind is one nothing adds up.
  const { sensors, rooms } = props.reading.notCounted;
  if (sensors === 0) {
    return undefined;
  }
  return {
    title: t(`xray.energy.side.not_counted_${when.value}`, {
      count: sensors,
      rooms,
    }),
    text: props.reading.setUp
      ? t("xray.energy.side.not_counted_text")
      : t("xray.energy.side.not_set_up_found_text"),
  };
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
  <aside class="flex flex-col gap-6 p-5 sm:p-6" data-xray-energy-side>
    <!-- On a phone, the card above the rooms says this. -->
    <div :class="{ 'max-lg:hidden': totalAbove }">
      <XrayEnergyTotal :reading="reading" :at="at" />
    </div>

    <div
      class="flex items-center gap-3.5 rounded-xl border border-default bg-muted p-4"
      data-xray-energy-say
    >
      <SpookGhost :light="!hass.themes.darkMode" mood="happy" :size="58" />
      <p class="text-[13.5px] leading-snug text-default">{{ ghost }}</p>
    </div>

    <div
      v-if="alwaysOnToday"
      class="flex flex-col items-start gap-2.5"
      data-xray-energy-always-on-today
    >
      <p class="text-[13.5px] leading-snug text-default">
        {{ alwaysOnToday.text }}
      </p>
      <UButton
        :to="alwaysOnToday.to"
        :icon="POWER_SLEEP_OFF_ICON"
        color="neutral"
        variant="outline"
        :label="t('xray.energy.always_on.see')"
        data-xray-energy-see-always-on
      />
    </div>

    <UButton
      v-if="!reading.setUp"
      :href="ENERGY_PATH"
      external
      icon="i-mdi-open-in-new"
      class="self-start"
      :label="t('xray.energy.side.set_up')"
      data-xray-energy-set-up
      @click="openEnergy"
    />

    <p
      v-if="noRoom"
      class="text-[12.5px] leading-snug text-muted"
      data-xray-energy-no-room
    >
      {{ noRoom }}
    </p>

    <p
      v-if="reading.over || reading.partsOver"
      class="text-[12.5px] leading-snug text-muted"
      data-xray-energy-over
    >
      {{
        reading.over
          ? t(`xray.energy.side.over_${when}`)
          : t("xray.energy.side.parts_over")
      }}
    </p>

    <section v-if="sources.length > 0">
      <h3
        class="mb-1 text-[10.5px] font-bold tracking-[0.09em] text-dimmed uppercase"
      >
        {{ t("xray.energy.side.from_title") }}
      </h3>
      <ul class="divide-y divide-default">
        <li
          v-for="source in sources"
          :key="source.key"
          class="flex items-start gap-3 py-2.5"
          :data-xray-energy-source="source.type"
        >
          <span
            class="grid size-7.5 shrink-0 place-items-center rounded-lg bg-elevated text-muted"
          >
            <UIcon :name="source.icon" class="size-4" />
          </span>
          <span class="min-w-0 flex-1 text-[13px] leading-snug">
            <strong class="block font-semibold text-highlighted">
              {{ source.title }}
            </strong>
            <span class="text-muted">{{ source.detail }}</span>
          </span>
          <span
            v-if="source.amount"
            class="shrink-0 font-display text-[15px] font-semibold text-highlighted"
          >
            {{ source.amount }}
          </span>
        </li>
      </ul>
    </section>

    <p
      v-if="reading.when === 'today' && missing.length > 0"
      class="text-[12.5px] leading-snug text-muted"
      data-xray-energy-missing
    >
      {{ t("xray.energy.side.missing_today", { names: missing.join(", ") }) }}
    </p>

    <section v-if="most.length > 0">
      <h3
        class="mb-1 flex items-baseline justify-between text-[10.5px] font-bold tracking-[0.09em] text-dimmed uppercase"
      >
        {{ t(`xray.energy.side.most_${when}`) }}
      </h3>
      <ul class="divide-y divide-default">
        <li v-for="user in most" :key="user.id" data-xray-energy-most>
          <RouterLink
            :to="{
              path: focusPath(user.id),
              query: {
                view: inList ? 'list' : 'picture',
                lens: 'energy',
                ...(when === 'today' ? { energy: 'today' } : {}),
              },
            }"
            class="group flex items-center gap-3 py-2.5 focus-visible:outline-2 focus-visible:outline-primary"
          >
            <span
              class="grid size-7.5 shrink-0 place-items-center rounded-lg bg-elevated text-muted"
              aria-hidden="true"
            >
              <UIcon :name="user.icon" class="size-4" />
            </span>
            <span class="min-w-0 flex-1 text-[13px] leading-snug">
              <strong class="block font-semibold text-highlighted">
                {{ user.title }}
              </strong>
              <span class="text-muted">{{ user.amount }}</span>
            </span>
            <UIcon
              name="i-mdi-chevron-right"
              class="size-4 shrink-0 text-dimmed group-hover:text-default"
            />
          </RouterLink>
        </li>
      </ul>
    </section>

    <section v-if="notCounted">
      <h3
        class="mb-1 text-[10.5px] font-bold tracking-[0.09em] text-dimmed uppercase"
      >
        {{
          reading.setUp
            ? t("xray.energy.side.not_counted_title")
            : t("xray.energy.side.not_set_up_found")
        }}
      </h3>
      <div class="flex items-start gap-3 py-2.5" data-xray-energy-not-counted>
        <span
          class="grid size-7.5 shrink-0 place-items-center rounded-lg bg-elevated text-muted"
        >
          <UIcon :name="SMART_PLUG_ICON" class="size-4" />
        </span>
        <span class="min-w-0 flex-1 text-[13px] leading-snug">
          <strong class="block font-semibold text-highlighted">
            {{ notCounted.title }}
          </strong>
          <span class="text-muted">{{ notCounted.text }}</span>
        </span>
      </div>
    </section>

    <p
      v-if="!reading.setUp"
      class="rounded-xl border border-dashed border-accented px-4 py-3 text-[12px] leading-snug text-dimmed"
    >
      <strong class="font-semibold text-muted">
        {{ t("xray.energy.side.why_title") }}
      </strong>
      {{ t("xray.energy.side.why_text") }}
    </p>
  </aside>
</template>
