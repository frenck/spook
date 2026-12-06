<script setup lang="ts">
/**
 * Always on, inside its power on the focus page of a device: the lowest
 * hour of each of the last seven days, with a line where always on is,
 * its kWh a day, or why I cannot tell yet. And the switch to say it is
 * meant to be on, like a fridge.
 *
 * Only in the page while it shows, so the week is asked only then. After
 * the switch, the week is asked again, and the switch shows what that
 * answer holds, never what it hoped for. Spook can keep a device meant to
 * be on whatever it was told: then it says so, under the switch.
 */
import type { XrayAlwaysOnDevice } from "@spook/shared/websocket/xray-always-on";
import { setXrayAlwaysOnMeant } from "@spook/shared/websocket/xray-always-on-meant";
import type { XrayOverview } from "@spook/shared/websocket/xray-overview";
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useStrings } from "../../composables/strings";
import { useXrayAlwaysOn } from "../../composables/xray-energy";
import { useHass } from "../../hass";
import { POWER_SLEEP_OFF_ICON } from "../../spook-icons";
import {
  dayText,
  kwhADayText,
  reasonSentence,
  wattsOf,
  wattsText,
} from "../../xray-always-on-words";
import { standsFor } from "../../xray-energy-home";

const props = defineProps<{
  deviceId: string;
  overview: XrayOverview;
}>();

/**
 * What it says of the device, for the side of the page: one answer, never
 * a second ask. Undefined again once this part is gone.
 */
const emit = defineEmits<{
  answer: [device: XrayAlwaysOnDevice | undefined];
}>();

const t = useStrings();
const toast = useToast();
const hass = useHass();
const language = computed(() => hass.value.language || "en");

const { alwaysOn, problem, retrying, retry, refresh } = useXrayAlwaysOn();

/** The device as the backend lists it: by the device it stands for. */
const device = computed(() => {
  const id = standsFor(props.overview)(props.deviceId);
  return alwaysOn.value?.devices.find((each) => each.device === id);
});

watch(device, (found) => emit("answer", found), { immediate: true });
onBeforeUnmount(() => emit("answer", undefined));

const amount = computed(() => {
  const found = device.value;
  return found?.watts === null || found === undefined
    ? undefined
    : {
        ...wattsOf(found.watts, language.value),
        // Nothing always on comes to nothing a day: the sentence says so.
        kwh:
          found.watts === 0
            ? undefined
            : kwhADayText(found.kwh_a_day ?? 0, language.value, t),
      };
});

const shortDay = (date: string) =>
  new Intl.DateTimeFormat(language.value, {
    weekday: "short",
    // An ISO date is midnight in UTC: read it there, or it is a day off.
    timeZone: "UTC",
  }).format(new Date(`${date}T00:00:00Z`));

/** The seven lows as bars, against the highest of them and always on. */
const week = computed(() => {
  const found = device.value;
  const days = alwaysOn.value?.days ?? [];
  if (found === undefined || days.length === 0) {
    return undefined;
  }

  const known = found.lows.filter((low) => low !== null);
  if (known.length === 0) {
    return undefined;
  }

  // A fifth above the highest: room over the bars for the line's number.
  const top = Math.max(1, ...known, found.watts ?? 0) * 1.2;
  return {
    line:
      found.watts === null
        ? undefined
        : {
            bottom: (found.watts / top) * 100,
            text: wattsText(found.watts, language.value),
          },
    bars: days.map((day, index) => {
      const low = found.lows[index] ?? null;
      return {
        day,
        short: shortDay(day),
        low,
        value: low === null ? undefined : wattsText(low, language.value),
        // A day at always on is drawn full, the others lighter: the line
        // runs through the days that set it.
        atMedian:
          low !== null &&
          found.watts !== null &&
          wattsText(low, language.value) ===
            wattsText(found.watts, language.value),
        // A low of 0 W still shows: a thin line on the floor.
        height: low === null ? 0 : Math.max(1.5, (low / top) * 100),
        title:
          low === null
            ? t("xray.focus.power.always_on.day_missing", {
                day: dayText(day, language.value),
              })
            : t("xray.focus.power.always_on.day", {
                day: dayText(day, language.value),
                value: wattsText(low, language.value),
              }),
      };
    }),
  };
});

/** In words: what the week says, or why I cannot tell yet. */
const said = computed(() => {
  const found = device.value;
  if (found === undefined) {
    return undefined;
  }

  if (found.reason !== null) {
    return reasonSentence(
      found.reason,
      {
        from: found.from,
        parts: [],
        language: language.value,
        lows: found.lows,
      },
      t,
    );
  }

  const known = found.lows.filter((low) => low !== null);
  if (found.watts === null || known.length === 0) {
    return undefined;
  }
  if (found.watts === 0) {
    return t("xray.focus.power.always_on.said_zero");
  }

  const low = wattsText(Math.min(...known), language.value);
  const high = wattsText(Math.max(...known), language.value);
  // Inside a sentence: "under 0.1 kWh a day", not "Under".
  const kwh =
    (found.kwh_a_day ?? 0) < 0.1
      ? t("xray.focus.power.always_on.under_tenth")
      : kwhADayText(found.kwh_a_day ?? 0, language.value, t);
  return low === high
    ? t("xray.focus.power.always_on.said_same", { low, kwh })
    : t("xray.focus.power.always_on.said", { low, high, kwh });
});

/** How long the switch waits for the week after it was flipped. */
const WAIT_AT_MOST = 30_000;

// Flipped, and the week after it not in yet: the switch shows it is busy,
// and stays at what the last answer holds.
const waiting = ref(false);
// What the person asked for, once the week after it came: when that week
// says otherwise, Spook kept it so, and the page says why.
const told = ref<boolean>();
let asked: boolean | undefined;
let sent = false;
let giveUp: ReturnType<typeof setTimeout> | undefined;
// Counts up for every flip. After the wait gave up, the switch can flip
// again while the first command still runs: what that one answers late
// belongs to no flip anymore, and changes nothing.
let flips = 0;

const stopWaiting = () => {
  clearTimeout(giveUp);
  giveUp = undefined;
  waiting.value = false;
  sent = false;
};

// The first week after the command is the answer to it, agreeing or not.
// Waiting for agreement hangs on a device Spook keeps meant to be on.
watch(alwaysOn, () => {
  if (waiting.value && sent) {
    told.value = asked;
    stopWaiting();
  }
});

onBeforeUnmount(() => clearTimeout(giveUp));

const meant = computed(() => device.value?.meant_on ?? false);

/** Switched off, and Spook keeps it on: on its list, or with its label. */
const kept = computed(() => told.value === false && meant.value);

const flip = async (value: boolean) => {
  const found = device.value;
  if (found === undefined || waiting.value) {
    return;
  }

  const thisFlip = ++flips;
  asked = value;
  sent = false;
  told.value = undefined;
  waiting.value = true;
  // No week came: the switch stops waiting, at what Spook holds.
  giveUp = setTimeout(() => {
    if (thisFlip === flips) {
      stopWaiting();
    }
  }, WAIT_AT_MOST);

  try {
    await setXrayAlwaysOnMeant(hass.value, found.device, value);
  } catch (error) {
    if (thisFlip !== flips) {
      return;
    }

    stopWaiting();
    toast.add({
      color: "error",
      icon: "i-mdi-alert-circle-outline",
      title: t("xray.focus.power.always_on.refused"),
      description: (error as { message?: string } | undefined)?.message,
    });
    return;
  }

  // Gave up on it already, or flipped again since: the week shows how it
  // is, without this one.
  if (thisFlip !== flips || !waiting.value) {
    return;
  }

  // The command ticks `energy` too, but that tick can come before this
  // answer does: asking once more makes sure a week after it arrives.
  sent = true;
  refresh();
};

const switchId = computed(
  () => `xray-always-on-meant-${encodeURIComponent(props.deviceId)}`,
);
</script>

<template>
  <div
    v-if="problem === 'failed'"
    class="mt-4 flex flex-wrap items-center gap-3 border-t border-(--xray-border) pt-3.5"
    data-xray-focus-always-on-problem
  >
    <p role="status" class="min-w-0 flex-1 text-[13px] text-(--xray-text)">
      {{ t("xray.focus.power.always_on.failed") }}
    </p>
    <UButton
      color="neutral"
      variant="outline"
      size="sm"
      :icon="retrying ? 'i-mdi-loading' : 'i-mdi-refresh'"
      :ui="{ leadingIcon: retrying ? 'animate-spin' : '' }"
      :aria-disabled="retrying"
      data-xray-retry
      @click="retry"
    >
      {{ t("xray.try_again") }}
    </UButton>
  </div>

  <section
    v-else-if="device"
    class="mt-4 border-t border-(--xray-border) pt-3.5"
    :aria-label="t('xray.focus.power.always_on.title')"
    data-xray-focus-always-on
  >
    <h4
      class="flex items-center gap-1.5 text-[12.5px] font-semibold text-(--xray-highlighted)"
    >
      <UIcon
        :name="POWER_SLEEP_OFF_ICON"
        class="size-3.5 text-(--xray-always)"
        aria-hidden="true"
      />
      {{ t("xray.focus.power.always_on.title") }}
    </h4>

    <p
      class="mt-1.5 flex flex-wrap items-baseline gap-x-2"
      data-xray-focus-always-on-value
    >
      <template v-if="amount">
        <span
          class="xray-energy-amount font-display text-[26px]! leading-none font-bold"
          data-always
        >
          {{ amount.number }}<small>{{ amount.unit }}</small>
        </span>
        <span v-if="amount.kwh" class="text-[13px] text-(--xray-muted)">
          {{ amount.kwh }}
        </span>
      </template>
      <span
        v-else
        class="font-display text-[18px] leading-tight font-bold text-(--xray-muted)"
      >
        {{ t("xray.focus.power.always_on.cannot_tell") }}
      </span>
    </p>

    <figure v-if="week" class="mt-3" data-xray-focus-always-on-week>
      <figcaption class="mb-2 text-[12px] text-(--xray-dimmed)">
        {{ t("xray.focus.power.always_on.lows") }}
      </figcaption>
      <div
        class="relative h-24 border-b border-(--xray-border)"
        aria-hidden="true"
      >
        <div class="flex h-full items-end gap-1.5">
          <span
            v-for="bar in week.bars"
            :key="bar.day"
            class="flex-1 rounded-t-[3px]"
            :class="
              bar.low === null
                ? 'border border-b-0 border-dashed border-(--xray-border)'
                : bar.atMedian
                  ? 'bg-(--xray-always)'
                  : 'xray-always-day'
            "
            :style="{ height: bar.low === null ? '100%' : `${bar.height}%` }"
            :title="bar.title"
            :data-missing="bar.low === null || undefined"
            :data-at-median="bar.atMedian || undefined"
          />
        </div>
        <span
          v-if="week.line"
          class="absolute inset-x-0 border-t-2 border-dashed border-(--xray-always)"
          :style="{ bottom: `${week.line.bottom}%` }"
          data-xray-focus-always-on-line
        >
          <b
            class="absolute end-0 bottom-0.5 text-xs font-semibold text-(--xray-always)"
          >
            {{ week.line.text }}
          </b>
        </span>
      </div>
      <div class="mt-1 flex gap-1.5 text-center" aria-hidden="true">
        <span
          v-for="bar in week.bars"
          :key="bar.day"
          class="min-w-0 flex-1 leading-tight"
        >
          <b
            class="block truncate text-xs font-semibold text-(--xray-highlighted)"
          >
            {{ bar.value ?? "·" }}
          </b>
          <span class="block truncate text-xs text-(--xray-dimmed)">
            {{ bar.short }}
          </span>
        </span>
      </div>
      <!-- Every day in words, for a screen reader: the picture says less. -->
      <ul class="sr-only" data-xray-focus-always-on-days>
        <li v-for="bar in week.bars" :key="bar.day">{{ bar.title }}</li>
      </ul>
    </figure>

    <p
      v-if="said"
      class="mt-3 text-[13px] text-(--xray-text)"
      :class="{ 'text-warning!': device.reason !== null }"
      data-xray-focus-always-on-said
    >
      {{ said }}
    </p>

    <div
      class="mt-3 flex items-start gap-3 rounded-xl border border-(--xray-border) px-3.5 py-3"
      data-xray-focus-always-on-meant
    >
      <div class="min-w-0 flex-1">
        <label
          :for="switchId"
          class="block text-[13px] font-semibold text-(--xray-highlighted)"
        >
          {{ t("xray.focus.power.always_on.meant") }}
        </label>
        <!-- Kept on after it was switched off: why, instead of "You told me". -->
        <p
          :id="`${switchId}-description`"
          class="text-[12.5px] leading-snug"
          :class="kept ? 'text-warning' : 'text-(--xray-muted)'"
          :role="kept ? 'status' : undefined"
          :data-xray-focus-always-on-kept="kept || undefined"
        >
          {{
            kept
              ? t("xray.focus.power.always_on.meant_kept")
              : meant
                ? t("xray.focus.power.always_on.meant_on")
                : t("xray.focus.power.always_on.meant_off")
          }}
        </p>
      </div>
      <USwitch
        :id="switchId"
        :model-value="meant"
        :loading="waiting"
        loading-icon="i-mdi-loading"
        :disabled="waiting"
        :aria-describedby="`${switchId}-description`"
        class="mt-0.5 shrink-0"
        @update:model-value="flip"
      />
    </div>
  </section>
</template>
