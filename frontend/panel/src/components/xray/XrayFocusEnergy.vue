<script setup lang="ts">
/**
 * Its power, on the focus page of a device: what it uses, gives or reads
 * right now and today, its hours of today, and in one sentence how the
 * energy settings count it. For a device with a counted meter, what is
 * always on of it too (`XrayFocusAlwaysOn.vue`), which asks for its week
 * only while it shows. In every lens.
 *
 * Only in the page while it shows: Today comes from the page, which follows
 * the recorder's statistics only when this block has a Today (`hasToday`),
 * and the hours of its power sensor are asked of Home Assistant's own
 * statistics, again once an hour. Those hours are
 * extra: when they fail or there are none, Now, Today and the sentence
 * stay, and nothing says it went wrong.
 */
import type { XrayAlwaysOnDevice } from "@spook/shared/websocket/xray-always-on";
import type { XrayEnergy } from "@spook/shared/websocket/xray-energy";
import type { XrayEnergyToday } from "@spook/shared/websocket/xray-energy-today";
import {
  fetchPowerHours,
  type PowerHour,
} from "@spook/shared/websocket/recorder-statistics";
import type { XrayOverview } from "@spook/shared/websocket/xray-overview";
import { timeOptionsOf } from "@spook/shared/time";
import { computed, onScopeDispose, shallowRef, watch } from "vue";
import { useStrings } from "../../composables/strings";
import { useHass } from "../../hass";
import { ENERGY_MONITOR_ICON } from "../../spook-icons";
import type { EnergyWhen } from "../../xray-energy-home";
import type { EnergyOfDevice } from "../../xray-energy-room";
import { supplies, tileWords } from "../../xray-energy-room-words";
import { amountOf, amountText } from "../../xray-energy-words";
import {
  hasAlwaysOn,
  hasToday,
  hourNow,
  readFocusEnergy,
  readHours,
  type FocusHours,
  type HourBar,
} from "../../xray-focus-energy";
import XrayFocusAlwaysOn from "./XrayFocusAlwaysOn.vue";

const props = defineProps<{
  deviceId: string;
  overview: XrayOverview;
  energy: XrayEnergy;
  /** What the home used today, only when its Today shows: none asked else. */
  today?: XrayEnergyToday;
}>();

const emit = defineEmits<{
  /** What is always on of it, once its part has an answer. */
  alwaysOn: [device: XrayAlwaysOnDevice | undefined];
}>();

/** How often the numbers of Now are worked out again, like in a room. */
const STATES_EVERY = 5_000;
/** How often its hours are asked again: the recorder adds one an hour. */
const HOURS_EVERY = 60 * 60_000;
/** Asked from a little before midnight: a change of the clock loses none. */
const HOURS_BACK = 25 * 60 * 60_000;

const t = useStrings();
const hass = useHass();
const language = computed(() => hass.value.language || "en");

// The states, as they were at the last look: calm numbers.
const states = shallowRef(hass.value.states);
const at = shallowRef(new Date());
const statesTimer = setInterval(() => {
  states.value = hass.value.states;
  at.value = new Date();
}, STATES_EVERY);
onScopeDispose(() => clearInterval(statesTimer));

const reading = computed(() =>
  readFocusEnergy(
    props.deviceId,
    props.overview,
    props.energy,
    states.value,
    props.today,
  ),
);

// The day is the home's, like Today: midnight where Home Assistant is,
// not where the browser is.
const homeZone = computed(() => hass.value.config.time_zone);

/** The rows of the sensor asked, kept: what is today is read every tick. */
const rows = shallowRef<{ sensor: string; hours: PowerHour[] }>();
const askHours = async () => {
  const sensor = reading.value?.powerSensor ?? null;
  // Another sensor, or none: what was shown is not about it.
  if (rows.value?.sensor !== sensor) {
    rows.value = undefined;
  }
  if (sensor === null) {
    return;
  }
  const asked = new Date();
  try {
    const answer = await fetchPowerHours(
      hass.value,
      [sensor],
      new Date(asked.getTime() - HOURS_BACK),
      asked,
    );
    // Another sensor by now: this answer is not about it.
    if (reading.value?.powerSensor !== sensor) {
      return;
    }
    rows.value = { sensor, hours: answer[sensor] ?? [] };
  } catch {
    // Extra, not needed: without them the rest says what it knows. Only
    // when it is still about this sensor: a newer one keeps its own.
    if (reading.value?.powerSensor === sensor) {
      rows.value = undefined;
    }
  }
};
watch(() => reading.value?.powerSensor, askHours, { immediate: true });

// Read against the time of the last tick: past midnight, yesterday's
// hours leave at once, not at the next question.
const hours = computed((): FocusHours | undefined =>
  rows.value === undefined
    ? undefined
    : readHours(rows.value.hours, at.value, homeZone.value),
);
const hoursTimer = setInterval(askHours, HOURS_EVERY);
onScopeDispose(() => clearInterval(hoursTimer));

/** A tile: its title, its number and unit apart, and what it is. */
interface Tile {
  key: string;
  title: string;
  atLeast: boolean;
  number?: string;
  unit?: string;
  sub?: string;
}

const tileOf = (
  key: string,
  title: string,
  device: EnergyOfDevice | undefined,
  when: EnergyWhen,
): Tile => {
  if (device === undefined) {
    return { key, title, atLeast: false };
  }
  // Of the other kind only: it measures, just not this.
  if (device.role === "nothing") {
    return {
      key,
      title,
      atLeast: false,
      sub: t("xray.energy.room.tile.energy_only"),
    };
  }
  // Not on the energy dashboard, or only its energy: the sentence below
  // says so, once.
  const { sub } =
    device.role === "not_counted" || device.reads
      ? { sub: undefined }
      : tileWords(device, when, language.value, t);
  const amount =
    device.value === null
      ? undefined
      : amountOf(
          supplies(device) ? Math.abs(device.value) : device.value,
          when,
          language.value,
        );
  return {
    key,
    title,
    atLeast: device.value !== null && device.atLeast,
    number: amount?.number,
    unit: amount?.unit,
    sub,
  };
};

const timeText = (moment: Date) =>
  new Intl.DateTimeFormat(language.value, {
    hour: "2-digit",
    minute: "2-digit",
    ...timeOptionsOf(hass.value),
  }).format(moment);

const tiles = computed((): Tile[] => {
  const read = reading.value;
  if (!read) {
    return [];
  }
  const shown = [tileOf("now", t("xray.focus.power.now"), read.now, "now")];
  // A source gives the whole home: not a device's day, like in the room.
  // Nor for a device that measures power only.
  if (hasToday(props.deviceId, props.overview, props.energy)) {
    shown.push(
      tileOf(
        "today",
        read.until === null
          ? t("xray.focus.power.today")
          : t("xray.focus.power.today_until", {
              time: timeText(new Date(read.until)),
            }),
        read.today,
        "today",
      ),
    );
  }
  const highest = hours.value?.highest ?? null;
  if (highest !== null) {
    const { number, unit } = amountOf(highest, "now", language.value);
    shown.push({
      key: "highest",
      title: t("xray.focus.power.highest"),
      atLeast: false,
      number,
      unit,
      // The same rule as Now and Today: a number of PowerCalc's says so.
      sub: read.powerSensorEstimated
        ? t("xray.energy.room.tile.estimated")
        : undefined,
    });
  }
  return shown;
});

const hourText = (hour: number) => {
  const moment = new Date(2000, 0, 1, hour);
  return new Intl.DateTimeFormat(language.value, {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: timeOptionsOf(hass.value).hourCycle,
  }).format(moment);
};

/** When a bar's hour starts, in the home: in India at half past. */
const startText = (bar: HourBar) =>
  bar.start === null
    ? hourText(bar.hour)
    : new Intl.DateTimeFormat(language.value, {
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: timeOptionsOf(hass.value).hourCycle,
        timeZone: homeZone.value,
      }).format(new Date(bar.start));

const bars = computed(() => {
  const known = hours.value;
  // A highest without one average: no bars to draw, and none drawn empty.
  if (!known || known.busiest === null) {
    return undefined;
  }
  const top = Math.max(1, ...known.bars.map((bar) => bar.mean ?? 0));
  const current = hourNow(at.value, homeZone.value);
  return {
    label:
      known.busiest === null
        ? undefined
        : t("xray.focus.power.bars", {
            hour: startText(known.bars[known.busiest]!),
            value: amountText(
              known.bars[known.busiest]!.mean!,
              "now",
              language.value,
            ),
          }),
    bars: known.bars.map((bar) => ({
      hour: bar.hour,
      height: bar.mean === null ? 0 : Math.max(2, (bar.mean / top) * 100),
      current: bar.hour === current,
      title:
        bar.mean === null
          ? undefined
          : t("xray.focus.power.bar", {
              hour: startText(bar),
              value: amountText(bar.mean, "now", language.value),
            }),
    })),
    ticks: [0, 6, 12, 18].map(hourText),
  };
});

const areaName = (area: string | null) =>
  area === null
    ? undefined
    : (props.overview.areas.find((each) => each.id === area)?.name ?? area);

/** How the energy settings count it, in a sentence or two. */
const sentence = computed(() => {
  const read = reading.value;
  if (!read) {
    return [];
  }
  const said: string[] = [];
  const { now } = read;
  switch (read.role) {
    case "counted": {
      said.push(
        read.countedAs === null
          ? t("xray.focus.power.counted")
          : t("xray.focus.power.counted_as", { name: read.countedAs }),
      );
      if (read.partOf !== null) {
        const area = areaName(read.partOf.area);
        said.push(
          area === undefined
            ? t("xray.focus.power.part_of_no_area", {
                meter: read.partOf.name,
              })
            : t("xray.focus.power.part_of", { meter: read.partOf.name, area }),
        );
      }
      if (now.reads) {
        said.push(t("xray.energy.room.device.power_not_counted"));
      } else if (now.energyOnly) {
        said.push(t("xray.energy.room.device.energy_only"));
      }
      break;
    }
    case "source": {
      if (now.value !== null) {
        const value = amountText(Math.abs(now.value), "now", language.value);
        let key = "xray.energy.room.device.source_gives";
        if (now.value < 0 && supplies(now)) {
          key = "xray.energy.room.device.source_takes";
        } else if (now.atLeast) {
          key = "xray.energy.room.device.source_gives_at_least";
        }
        if (supplies(now)) {
          said.push(t(key, { value }));
        }
      }
      said.push(
        t(
          supplies(now)
            ? "xray.energy.room.device.source"
            : "xray.energy.room.device.source_home",
        ),
      );
      break;
    }
    default:
      said.push(t("xray.focus.power.not_counted"));
  }
  // What it shows is PowerCalc's. Nothing measures it only when nothing
  // of its own does: a real meter beside it measures, it only does not
  // make the number shown.
  if (read.estimated) {
    said.push(
      read.measured
        ? t("xray.energy.room.device.estimated")
        : t("xray.focus.power.estimated_only"),
    );
  }
  return said;
});
</script>

<template>
  <section
    v-if="reading"
    class="xray-focus-box"
    :aria-label="t('xray.focus.power.title')"
    :data-role="reading.role"
    data-xray-focus-power
  >
    <h3 class="xray-focus-box-title" aria-hidden="true">
      <UIcon :name="ENERGY_MONITOR_ICON" class="size-3.5" />
      {{ t("xray.focus.power.title") }}
    </h3>

    <ul class="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
      <li
        v-for="tile in tiles"
        :key="tile.key"
        class="flex min-w-0 flex-col gap-1 rounded-xl border border-(--xray-border) px-3.5 py-3"
        :data-xray-power-tile="tile.key"
      >
        <span
          class="text-[12.5px] leading-snug break-words text-(--xray-muted)"
        >
          {{ tile.title }}
        </span>
        <span
          v-if="tile.number !== undefined"
          class="mt-auto flex items-baseline gap-1 text-(--xray-highlighted)"
        >
          <span v-if="tile.atLeast" class="text-[12px] text-(--xray-muted)">
            {{ t("xray.energy.at_least") }}
          </span>
          <b class="font-display text-[26px] leading-none font-bold">
            {{ tile.number }}
          </b>
          <span class="text-[13px] text-(--xray-muted)">{{ tile.unit }}</span>
        </span>
        <span v-if="tile.sub" class="text-[12px] text-(--xray-dimmed)">
          {{ tile.sub }}
        </span>
      </li>
    </ul>

    <figure v-if="bars" class="mt-4" data-xray-power-bars>
      <div
        class="flex h-16 items-end gap-0.5 border-b border-(--xray-border)"
        role="img"
        :aria-label="bars.label"
      >
        <span
          v-for="bar in bars.bars"
          :key="bar.hour"
          class="flex-1 rounded-t-[3px]"
          :class="
            bar.current
              ? 'bg-(--xray-primary)'
              : 'bg-(--xray-primary) opacity-55'
          "
          :style="{ height: `${bar.height}%` }"
          :title="bar.title"
          :data-current="bar.current || undefined"
        />
      </div>
      <div
        class="mt-1 grid grid-cols-4 text-xs text-(--xray-dimmed)"
        aria-hidden="true"
      >
        <span v-for="tick in bars.ticks" :key="tick">{{ tick }}</span>
      </div>
      <!-- Every hour in words, for a screen reader: the picture says less. -->
      <ul class="sr-only" data-xray-power-hours>
        <template v-for="bar in bars.bars" :key="bar.hour">
          <li v-if="bar.title">{{ bar.title }}</li>
        </template>
      </ul>
    </figure>

    <p class="mt-3 text-[13px] text-(--xray-text)" data-xray-power-sentence>
      {{ sentence.join(" ") }}
    </p>

    <XrayFocusAlwaysOn
      v-if="hasAlwaysOn(deviceId, overview, energy)"
      :device-id="deviceId"
      :overview="overview"
      @answer="emit('alwaysOn', $event)"
    />
  </section>
</template>
