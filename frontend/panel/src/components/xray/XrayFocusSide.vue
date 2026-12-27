<script setup lang="ts">
import type { XrayConnectionsDevice } from "@spook/shared/websocket/xray-connections";
/**
 * Beside the walk: what I know of the thing, in words. The way home step by
 * step, as measured when its network says, with a word a hop and its age.
 * What connects through it, who sees it, its parts, and the way into Home
 * Assistant, one select away. Only what the answer says.
 */
import { keptQuery, useXrayLens } from "../../composables/xray-lens";
import type { XrayAlwaysOnDevice } from "@spook/shared/websocket/xray-always-on";
import type { XrayFocus } from "@spook/shared/websocket/xray-focus";
import { computed } from "vue";
import { useRoute } from "vue-router";
import { areaIcon } from "../../area-icons";
import { useStrings } from "../../composables/strings";
import {
  navigateInHomeAssistant,
  openEntitySettingsInHomeAssistant,
  useHass,
} from "../../hass";
import { batteryWords } from "../../xray-area-words";
import { focusPath, type FocusRead, type FocusStop } from "../../xray-focus";
import {
  sinceWords,
  stopSentence,
  aloneSentence,
  walkSummary,
  type FocusNames,
} from "../../xray-focus-words";
import { devicePath } from "../../xray-no-room";
import {
  somethingBetween,
  type RouteNode,
  type RouteRead,
} from "../../xray-route";
import {
  routeNodeIcon,
  routerNamed,
  routeRoleSentence,
} from "../../xray-route-icons";
import {
  hopSentence,
  measuredWords,
  routeSummary,
  strengthWord,
} from "../../xray-route-words";
import {
  ENERGY_MONITOR_ICON,
  POWER_SLEEP_OFF_ICON,
  type Icon,
} from "../../spook-icons";
import type { FocusCounting } from "../../xray-focus-energy";
import { kwhADayText, wattsText } from "../../xray-always-on-words";
import SpookGhost from "../SpookGhost.vue";
import XrayIcon from "./XrayIcon.vue";
import XrayOpenInVSCode from "./XrayOpenInVSCode.vue";

const props = defineProps<{
  focus: XrayFocus;
  read: FocusRead;
  names: FocusNames;
  when: (at: string) => string;
  /** The level a battery is low at, by Spook's setting, once known. */
  lowAt: number | undefined;
  /** The way home as measured, once read. */
  measured?: RouteRead;
  language?: string;
  now?: Date;
  /** How the energy settings count it, undefined for not at all. */
  counting?: FocusCounting;
  /** What is always on of it, from its power block: never asked here. */
  alwaysOn?: XrayAlwaysOnDevice;
  /** What its network says of it, once read. */
  network?: XrayConnectionsDevice;
  /** How many are on it or behind it, as its network says: see `onOrBehind`. */
  behind?: number;
  /** What its network says could not be read: the rest of the page stays. */
  networkFailed?: boolean;
  /** A retry of that read is under way. */
  networkRetrying?: boolean;
}>();
const emit = defineEmits<{ networkRetry: [] }>();

const retryNetwork = () => {
  if (!props.networkRetrying) {
    emit("networkRetry");
  }
};
const t = useStrings();
const lens = useXrayLens();
const hass = useHass();
const route = useRoute();

const list = (items: string[]) =>
  new Intl.ListFormat(hass.value.language || "en", {
    type: "conjunction",
  }).format(items);

const entity = computed(() => props.focus.entity);
const picked = computed(() => props.read.picked);

/**
 * Where it is drawn in a room: a twin is drawn as its leader, in the
 * leader's room, so that is where "show it" goes.
 */
const drawnAs = computed(() => {
  const stop = picked.value;
  if (!stop) {
    return undefined;
  }
  const leader =
    stop.device.twin_of === null
      ? undefined
      : props.focus.others[stop.device.twin_of];
  return leader
    ? { id: leader.id, area: leader.area }
    : { id: stop.id, area: stop.area };
});

const title = computed(() => entity.value?.name ?? picked.value?.name ?? "");

const where = computed(() =>
  [
    entity.value && picked.value
      ? t("xray.focus.entity.on_device", { device: picked.value.name })
      : undefined,
    props.focus.area ? props.focus.area.name : t("xray.room.door.no_room"),
    props.focus.floor?.name,
  ]
    .filter(Boolean)
    .join(" · "),
);

const toFocus = (id: string) => ({
  path: focusPath(id),
  query: keptQuery(route.query),
});

const routeOf = (area: string | null) =>
  area === null ? "/xray/no-room" : `/xray/area/${encodeURIComponent(area)}`;

/** What I tell first, beside the ghost. */
const said = computed((): string[] => {
  const read = props.read;
  const stop = picked.value;
  if (!stop) {
    return [t("xray.focus.say.no_device")];
  }

  const said = walkSummary(
    read,
    props.names,
    t,
    list,
    somethingBetween(props.measured),
  );
  if (stop.mark === "unreachable") {
    said.unshift(sinceWords(stop.unavailableSince, props.when, t));
  }
  if (read.cause) {
    said.push(
      read.cause.via === "part_of"
        ? t("xray.focus.say.cause_part_of", { device: read.cause.name })
        : t("xray.focus.say.cause", { hub: read.cause.name }),
    );
  }
  if (props.measured) {
    said.push(...routeSummary(props.measured, t));
  }
  if (read.behindCount > 0) {
    said.push(t("xray.focus.say.hub", { count: read.behindCount }));
  }
  if (read.cutOff.length > 0) {
    said.push(t("xray.focus.say.cut_off", { count: read.cutOff.length }));
  }
  if (read.twins.length > 0) {
    said.push(t("xray.focus.say.twin", { count: read.twins.length + 1 }));
  }
  return said;
});

/** The measured hops, when there are any: those go first in the list. */
const hops = computed(() => props.measured?.hops ?? []);

/** Where the measured way ends: Home Assistant's radio, or where I lose it. */
const end = computed(() => hops.value[hops.value.length - 1]?.to);

/** A node of the way by its index, as the strip draws it. */
const nodeIcon = (index: number) =>
  routeNodeIcon(hops.value, index, picked.value?.id);
/** A node only an address names, in a typewriter's letters. */
const byAddress = (node: RouteNode, index: number) =>
  !node.stop && !routerNamed(hops.value, index);

const age = computed(() =>
  props.measured
    ? measuredWords(
        props.measured,
        props.language ?? "en",
        props.now ?? new Date(),
        t,
      )
    : "",
);

/** The colour of a hop's word. Its line and the word say it without. */
const HOP_TONES = {
  strong: "text-primary",
  medium: "text-primary",
  weak: "text-warning",
  none: "text-error",
  unknown: "text-muted",
} as const;

interface Row {
  key: string;
  icon: Icon;
  tone: "bad" | "warn" | "neutral" | "always";
  title: string;
  text?: string;
}

const BUBBLES = {
  bad: "bg-error/12 text-error",
  warn: "bg-warning/12 text-warning",
  neutral: "bg-elevated text-muted",
  always: "bg-(--xray-always-soft) text-(--xray-always)",
} as const;

const known = computed((): Row[] => {
  const device = props.focus.device;
  const stop = picked.value;
  if (!device || !stop) {
    return [];
  }

  const rows: Row[] = [];
  if (device.manufacturer || device.model) {
    rows.push({
      key: "maker",
      icon: "i-mdi-tag-outline",
      tone: "neutral",
      title: device.manufacturer
        ? t("xray.room.side.made_by", { manufacturer: device.manufacturer })
        : t("xray.room.side.model_only", { model: device.model ?? "" }),
      text:
        device.manufacturer && device.model
          ? t("xray.room.side.model", { model: device.model })
          : undefined,
    });
  }
  if (stop.mark === "unreachable") {
    rows.push({
      key: "unreachable",
      icon: "i-mdi-lan-disconnect",
      tone: "bad",
      title: t("xray.room.side.unreachable_title"),
      text: sinceWords(stop.unavailableSince, props.when, t),
    });
  }
  if (stop.mark === "off") {
    rows.push({
      key: "off",
      icon: "i-mdi-power-plug-off-outline",
      tone: "neutral",
      title: t("xray.room.side.off_title"),
      text: t("xray.room.side.off"),
    });
  }
  const battery = batteryWords(
    stop.device.battery,
    stop.device.battery_low,
    props.lowAt,
    t,
  );
  if (battery) {
    rows.push({
      key: "battery",
      icon: stop.device.battery_low
        ? "i-mdi-battery-alert-variant-outline"
        : "i-mdi-battery-outline",
      tone: stop.device.battery_low ? "warn" : "neutral",
      ...battery,
    });
  }
  // Of its integration, never of the device: a cloud integration's vacuum
  // can be on your Wi-Fi all the same.
  const network = props.network;
  if (network?.reached_over) {
    rows.push({
      key: "reached_over",
      icon:
        network.reached_over === "cloud"
          ? "i-mdi-cloud-outline"
          : "i-mdi-home-outline",
      tone: "neutral",
      title: t(`xray.connections.network.${network.reached_over}`),
      text: t("xray.connections.network.integration_text"),
    });
  }
  if (network?.on_network) {
    rows.push({
      key: "on_network",
      icon: "i-mdi-lan",
      tone: "neutral",
      title: t("xray.connections.network.on_network"),
      text: t("xray.connections.network.on_network_text"),
    });
  }
  if (network && network.clients_without_device > 0) {
    rows.push({
      key: "others",
      icon: "i-mdi-devices",
      tone: "neutral",
      title: t("xray.connections.network.others", {
        count: network.clients_without_device,
      }),
      text: t("xray.connections.network.others_text"),
    });
  }
  for (const each of [device, ...props.read.twins]) {
    if (each.area_inherited) {
      rows.push({
        key: `inherited-${each.id}`,
        icon: "i-mdi-home-import-outline",
        tone: "neutral",
        title: t("xray.room.side.inherited_title"),
        text: t("xray.focus.side.inherited", { device: each.name }),
      });
    }
    if (each.area_from_whole) {
      rows.push({
        key: `from-whole-${each.id}`,
        icon: "i-mdi-home-import-outline",
        tone: "neutral",
        title: t("xray.room.side.from_whole_title"),
        text: t("xray.focus.side.from_whole", { device: each.name }),
      });
    }
  }
  // Only with a number above 0: why there is none, or that nothing of it
  // is always on, is said in its power block.
  const always = props.alwaysOn;
  if (always && always.watts !== null && always.watts > 0) {
    const language = props.language ?? "en";
    rows.push({
      key: "always_on",
      icon: POWER_SLEEP_OFF_ICON,
      tone: "always",
      title: t("xray.focus.power.side_always_on", {
        value: wattsText(always.watts, language),
      }),
      text: t("xray.focus.power.side_always_on_text", {
        kwh: kwhADayText(always.kwh_a_day ?? 0, language, t),
      }),
    });
  }
  // Only what a meter in the energy settings counts: a sensor they leave
  // out is no part of the energy dashboard.
  const counting = props.counting;
  if (counting?.role === "counted") {
    const { countedAs: name, partOf } = counting;
    let text: string | undefined;
    if (name !== null && partOf !== null) {
      text = t("xray.focus.power.side_as_part_of", {
        name,
        meter: partOf.name,
      });
    } else if (name !== null) {
      text = t("xray.focus.power.side_as", { name });
    } else if (partOf !== null) {
      text = t("xray.focus.power.side_part_of", { meter: partOf.name });
    }
    rows.push({
      key: "energy",
      icon: ENERGY_MONITOR_ICON,
      tone: "neutral",
      title: t("xray.focus.power.side_title"),
      text,
    });
  }
  return rows;
});

/** Who sees it: the device itself and its twins, by integration. */
const seenBy = computed(() =>
  props.read.twins.length === 0 || !props.focus.device
    ? []
    : [props.focus.device, ...props.read.twins].map((each) => ({
        id: each.id,
        integration:
          each.integration_name ??
          each.integration ??
          t("xray.room.side.integration_unknown"),
        name: each.name,
      })),
);

/** The names in a room behind it: a few, and how many more. */
const behindText = (devices: FocusStop[]) => {
  const shown = devices.slice(0, 4).map((stop) => stop.name);
  const more = devices.length - shown.length;
  return more > 0
    ? t("xray.focus.side.behind_more", { list: list(shown), count: more })
    : t("xray.focus.side.behind", { list: list(shown) });
};

const alone = computed(
  () =>
    props.read.behindCount === 0 &&
    props.read.parts.length === 0 &&
    props.read.twins.length === 0 &&
    picked.value !== undefined &&
    picked.value.device.part_of === null,
);

/**
 * Alone in Home Assistant's sense: nothing has it as its hub. Its network
 * can still pass others on over it, like an access point: then the
 * sentence says whose sense it is, and what the network says, together.
 */
const aloneText = computed(() => aloneSentence(props.network, props.behind, t));

/** Opens a page of Home Assistant in the main window, if it is there. */
const openPage = (event: MouseEvent, path: string) => {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) {
    return;
  }
  if (navigateInHomeAssistant(path)) {
    event.preventDefault();
  }
};

const openEntity = (event: MouseEvent, entityId: string) => {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) {
    return;
  }
  if (openEntitySettingsInHomeAssistant(entityId)) {
    event.preventDefault();
  }
};

const entityPage = computed(() =>
  entity.value ? props.focus.pages.entities[entity.value.entity_id] : undefined,
);
</script>

<template>
  <aside class="flex flex-col gap-6 p-5 sm:p-6" data-xray-focus-side>
    <header>
      <h2 class="font-display text-2xl font-bold break-words text-highlighted">
        {{ title }}
      </h2>
      <p class="mt-1 text-sm text-muted">{{ where }}</p>
    </header>

    <div
      class="flex items-start gap-3 rounded-xl border border-default bg-elevated/40 p-4"
      data-xray-focus-said
    >
      <SpookGhost
        :light="!hass.themes.darkMode"
        :mood="picked?.mark === 'unreachable' ? 'uneasy' : 'happy'"
        :size="44"
        class="shrink-0"
      />
      <p class="text-[13.5px] leading-snug text-default">
        {{ said.join(" ") }}
      </p>
    </div>

    <slot name="look" />

    <section
      v-if="hops.length > 0"
      data-xray-focus-route
      :data-state="measured?.state"
    >
      <div class="mb-2 flex flex-wrap items-baseline justify-between gap-x-3">
        <h3 class="text-[13px] font-semibold text-highlighted">
          {{ t("xray.focus.side.way_home") }}
        </h3>
        <span class="text-[12px] text-muted" data-xray-focus-route-age>
          {{ age }}
        </span>
      </div>
      <ol>
        <li
          v-for="(hop, index) in hops"
          :key="`${index}-${hop.from.address}`"
          class="xray-side-hop"
          :data-strength="hop.strength ?? 'unknown'"
          :data-probably="hop.probably || undefined"
          :data-tried="hop.tried || undefined"
        >
          <p class="sr-only">
            {{ hopSentence(hop, t) }}
            {{ routeRoleSentence(hops, index, picked?.id, t) }}
          </p>
          <div class="flex items-start gap-3" aria-hidden="true">
            <span
              class="grid size-7.5 shrink-0 place-items-center rounded-lg bg-elevated text-muted"
            >
              <UIcon :name="nodeIcon(index)" class="size-4" />
            </span>
            <span class="min-w-0 flex-1 text-[13px] leading-snug">
              <strong
                class="block font-semibold break-words text-highlighted"
                :class="{ 'font-mono text-[12px]': byAddress(hop.from, index) }"
              >
                {{ hop.from.name }}
              </strong>
              <span v-if="hop.from.stop" class="text-muted">
                {{ names.area(hop.from.stop.area) }}
              </span>
            </span>
          </div>
          <div
            class="xray-side-hop-word flex items-center gap-2 py-2 ps-10 text-[12.5px] font-semibold"
            :class="
              hop.tried && hop.strength !== 'none'
                ? 'text-dimmed'
                : HOP_TONES[hop.strength ?? 'unknown']
            "
            aria-hidden="true"
          >
            <span>
              <template v-if="hop.tried">
                {{
                  t("xray.focus.route.tried_pill", {
                    strength: strengthWord(hop.strength, t, true),
                  })
                }}
              </template>
              <template v-else>
                <template v-if="hop.probably">
                  {{ t("xray.focus.route.probably") }} ·
                </template>
                {{ strengthWord(hop.strength, t, false, hop.protocol) }}
              </template>
            </span>
          </div>
        </li>
        <li v-if="end" class="flex items-start gap-3" aria-hidden="true">
          <span
            class="grid size-7.5 shrink-0 place-items-center rounded-lg bg-elevated text-muted"
          >
            <UIcon :name="nodeIcon(hops.length)" class="size-4" />
          </span>
          <span class="min-w-0 flex-1 text-[13px] leading-snug">
            <strong
              class="block font-semibold break-words text-highlighted"
              :class="{ 'font-mono text-[12px]': byAddress(end, hops.length) }"
            >
              {{ end.name }}
            </strong>
            <span v-if="end.stop" class="text-muted">
              {{ names.area(end.stop.area) }}
            </span>
          </span>
        </li>
        <li
          v-if="measured?.state === 'home'"
          class="mt-3 flex items-center gap-3 text-[13px] font-semibold text-highlighted"
        >
          <span
            class="grid size-7.5 shrink-0 place-items-center rounded-lg bg-primary text-inverted"
            aria-hidden="true"
          >
            <UIcon name="i-mdi-home-assistant" class="size-4" />
          </span>
          <span class="sr-only">
            {{ t("xray.focus.route.home", { device: end?.name ?? "" }) }}
          </span>
          <span aria-hidden="true">{{ t("xray.focus.walk.home_short") }}</span>
        </li>
        <li
          v-else-if="measured?.state === 'tried'"
          class="mt-3 text-[13px] text-muted"
        >
          {{ t("xray.focus.route.tried_short") }}
        </li>
        <li v-else class="mt-3 text-[13px] text-muted">
          {{ t("xray.focus.route.not_home", { device: end?.name ?? "" }) }}
        </li>
      </ol>
    </section>

    <section v-else-if="read.stops.length > 1" data-xray-focus-way>
      <h3 class="mb-1 text-[13px] font-semibold text-highlighted">
        {{ t("xray.focus.side.way_home") }}
      </h3>
      <ol class="divide-y divide-default">
        <li
          v-for="(stop, index) in read.stops.slice(1)"
          :key="stop.id"
          :data-xray-focus-step="stop.id"
        >
          <RouterLink
            :to="toFocus(stop.id)"
            class="group flex items-start gap-3 rounded-md py-3 hover:bg-elevated/50"
          >
            <span
              class="grid size-7.5 shrink-0 place-items-center rounded-lg text-[12px] font-bold tabular-nums"
              :class="
                stop.mark === 'unreachable' ? BUBBLES.bad : BUBBLES.neutral
              "
              aria-hidden="true"
            >
              {{ index + 1 }}
            </span>
            <span class="min-w-0 flex-1 text-[13px] leading-snug">
              <strong class="block font-semibold text-highlighted">
                {{ stop.name }}
              </strong>
              <span class="text-muted">
                {{ stopSentence(read.stops, index + 1, names, t) }}
                <template v-if="stop.mark === 'unreachable'">
                  {{ sinceWords(stop.unavailableSince, when, t) }}
                </template>
              </span>
            </span>
            <UIcon
              name="i-mdi-chevron-right"
              class="mt-2 size-4 shrink-0 text-dimmed group-hover:text-default"
            />
          </RouterLink>
        </li>
      </ol>
    </section>

    <section v-if="read.behind.length > 0" data-xray-focus-behind-side>
      <h3 class="mb-1 text-[13px] font-semibold text-highlighted">
        {{ t("xray.focus.side.through_it", { count: read.behindCount }) }}
      </h3>
      <ul class="divide-y divide-default">
        <li v-for="group in read.behind" :key="group.area?.id ?? ''">
          <RouterLink
            :to="{
              path: routeOf(group.area?.id ?? null),
              query: keptQuery(route.query),
            }"
            class="group flex items-start gap-3 rounded-md py-3 hover:bg-elevated/50"
          >
            <span
              class="grid size-7.5 shrink-0 place-items-center rounded-lg bg-elevated text-muted"
            >
              <XrayIcon
                :name="
                  group.area
                    ? areaIcon(group.area.icon)
                    : 'i-mdi-help-circle-outline'
                "
                class="size-4"
              />
            </span>
            <span class="min-w-0 flex-1 text-[13px] leading-snug">
              <strong class="block font-semibold text-highlighted">
                {{
                  t("xray.focus.side.room_count", {
                    area: [
                      group.area?.name ?? t("xray.room.door.no_room"),
                      group.floor?.name,
                    ]
                      .filter(Boolean)
                      .join(", "),
                    count: group.devices.length,
                  })
                }}
              </strong>
              <span class="text-muted">{{ behindText(group.devices) }}</span>
            </span>
            <UIcon
              name="i-mdi-chevron-right"
              class="mt-2 size-4 shrink-0 text-dimmed group-hover:text-default"
            />
          </RouterLink>
        </li>
      </ul>
    </section>

    <section v-if="seenBy.length > 0" data-xray-focus-seen-by>
      <h3 class="mb-1 text-[13px] font-semibold text-highlighted">
        {{ t("xray.focus.side.seen_by") }}
      </h3>
      <ul class="divide-y divide-default">
        <li v-for="each in seenBy" :key="each.id">
          <a
            :href="devicePath(each.id)"
            class="group flex items-start gap-3 rounded-md py-3 hover:bg-elevated/50"
            @click="openPage($event, devicePath(each.id))"
          >
            <span
              class="grid size-7.5 shrink-0 place-items-center rounded-lg bg-elevated text-muted"
            >
              <UIcon name="i-mdi-transit-connection-variant" class="size-4" />
            </span>
            <span class="min-w-0 flex-1 text-[13px] leading-snug">
              <strong class="block font-semibold text-highlighted">
                {{ each.integration }}
              </strong>
              <span class="text-muted">
                {{ t("xray.focus.side.seen_as", { device: each.name }) }}
              </span>
            </span>
            <UIcon
              name="i-mdi-open-in-new"
              class="mt-2 size-4 shrink-0 text-dimmed group-hover:text-default"
            />
          </a>
        </li>
      </ul>
    </section>

    <section v-if="read.parts.length > 0" data-xray-focus-parts-side>
      <h3 class="mb-1 text-[13px] font-semibold text-highlighted">
        {{ t("xray.focus.side.parts", { count: read.parts.length }) }}
      </h3>
      <ul class="divide-y divide-default">
        <li v-for="part in read.parts" :key="part.id">
          <RouterLink
            :to="toFocus(part.id)"
            class="group flex items-center gap-3 rounded-md py-2.5 text-[13px] hover:bg-elevated/50"
          >
            <UIcon
              :name="
                part.mark === 'unreachable'
                  ? 'i-mdi-lan-disconnect'
                  : 'i-mdi-puzzle-outline'
              "
              class="size-4 shrink-0"
              :class="part.mark === 'unreachable' ? 'text-error' : 'text-muted'"
            />
            <span class="min-w-0 flex-1 font-semibold text-highlighted">
              {{ part.name }}
            </span>
            <UIcon
              name="i-mdi-chevron-right"
              class="size-4 shrink-0 text-dimmed group-hover:text-default"
            />
          </RouterLink>
        </li>
      </ul>
    </section>

    <section v-if="known.length > 0" data-xray-know>
      <h3 class="mb-1 text-[13px] font-semibold text-highlighted">
        {{ t("xray.room.side.what_i_know") }}
      </h3>
      <ul class="divide-y divide-default">
        <li
          v-for="row in known"
          :key="row.key"
          class="flex items-start gap-3 py-3"
          :data-xray-know="row.key"
        >
          <span
            class="grid size-7.5 shrink-0 place-items-center rounded-lg"
            :class="BUBBLES[row.tone]"
          >
            <UIcon :name="row.icon" class="size-4" />
          </span>
          <span class="min-w-0 flex-1 text-[13px] leading-snug">
            <strong class="block font-semibold text-highlighted">
              {{ row.title }}
            </strong>
            <span v-if="row.text" class="text-muted">{{ row.text }}</span>
          </span>
        </li>
      </ul>
    </section>

    <div
      v-if="networkFailed"
      class="flex flex-wrap items-center gap-3"
      data-xray-network-problem
    >
      <p role="status" class="min-w-0 flex-1 text-[13px] text-muted">
        {{ t("xray.connections.network.failed") }}
      </p>
      <UButton
        color="neutral"
        variant="outline"
        size="sm"
        :icon="networkRetrying ? 'i-mdi-loading' : 'i-mdi-refresh'"
        :ui="{ leadingIcon: networkRetrying ? 'animate-spin' : '' }"
        :aria-disabled="networkRetrying"
        data-xray-retry
        @click="retryNetwork"
      >
        {{ t("xray.try_again") }}
      </UButton>
    </div>

    <div class="flex flex-wrap gap-2">
      <UButton
        v-if="focus.pages.device"
        :href="focus.pages.device"
        external
        icon="i-mdi-open-in-new"
        :label="t('xray.room.side.open_in')"
        data-xray-open-device
        @click="openPage($event, focus.pages.device)"
      />
      <UButton
        v-if="entity && entityPage"
        :href="entityPage"
        external
        :color="focus.pages.device ? 'neutral' : 'primary'"
        :variant="focus.pages.device ? 'outline' : 'solid'"
        icon="i-mdi-cog-outline"
        :label="t('xray.focus.side.entity_settings')"
        data-xray-open-entity
        @click="openEntity($event, entity.entity_id)"
      />
      <XrayOpenInVSCode
        v-if="entity && /^(automation|script)\./.test(entity.entity_id)"
        :entity-id="entity.entity_id"
      />
      <UButton
        v-if="drawnAs"
        :to="{
          path: routeOf(drawnAs.area),
          query:
            drawnAs.area === null
              ? keptQuery(route.query)
              : { ...keptQuery(route.query), device: drawnAs.id },
        }"
        color="neutral"
        variant="outline"
        icon="i-mdi-door-open"
        :label="
          t('xray.focus.side.show_in_room', { area: names.area(drawnAs.area) })
        "
        data-xray-show-in-room
      />
      <!-- Under the Energy lens only: there it is what the page is about. -->
      <UButton
        v-if="lens === 'energy' && counting"
        href="/energy"
        external
        color="neutral"
        variant="outline"
        :icon="ENERGY_MONITOR_ICON"
        :label="t('xray.focus.power.open_energy')"
        data-xray-open-energy
        @click="openPage($event, '/energy')"
      />
    </div>

    <p
      v-if="alone"
      class="border-t border-default pt-4 text-[12px] text-dimmed"
      data-xray-note="alone"
    >
      {{ aloneText }}
    </p>
  </aside>
</template>
