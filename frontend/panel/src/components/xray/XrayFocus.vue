<script setup lang="ts">
/**
 * X-ray on one thing: its walk home, the rooms on the way and nothing else,
 * what is on it, what connects through it, and beside it, in words, what I
 * know. A device, or an entity with its device.
 *
 * Followed live, see `useXrayFocus` for what asks for it again. Keyed by
 * the thing, so a step along the walk follows the next one from the start.
 */
import { keptQuery, useXrayPageLens } from "../../composables/xray-lens";
import type { XrayFocusOn } from "@spook/shared/websocket/xray-focus";
import type { XrayAlwaysOnDevice } from "@spook/shared/websocket/xray-always-on";
import { computed, nextTick, shallowRef, useTemplateRef, watch } from "vue";
import { useRoute } from "vue-router";
import { openEntitySettingsInHomeAssistant, useHass } from "../../hass";
import { useSpookSettings } from "../../composables/settings";
import { useNow } from "../../composables/now";
import { useStrings } from "../../composables/strings";
import { useXrayEnergy } from "../../composables/xray-energy";
import { onOrBehind } from "../../xray-connections-answer";
import { useXrayConnections } from "../../composables/xray-connections";
import { useXrayFocus } from "../../composables/xray-focus";
import { FROM_REPAIR, useFromRepair } from "../../composables/xray-from-repair";
import { useXrayProblemsWhile } from "../../composables/xray-problems";
import { useXrayZigbee2MqttRoutes } from "../../composables/xray-zigbee2mqtt-routes";
import { entityIcon } from "../../xray-area-icons";
import {
  focusPath,
  oneThing,
  readFocus,
  type FocusStop,
} from "../../xray-focus";
import {
  focusCounting,
  hasToday,
  measuresPower,
} from "../../xray-focus-energy";
import { focusNames, momentWords } from "../../xray-focus-words";
import { readRoute } from "../../xray-route";
import SpookGhost from "../SpookGhost.vue";
import XrayEnergyTodayFollow from "./XrayEnergyTodayFollow.vue";
import XrayFocusEnergy from "./XrayFocusEnergy.vue";
import XrayFromRepair from "./XrayFromRepair.vue";
import XrayFromRepairSide from "./XrayFromRepairSide.vue";
import XrayFocusLook from "./XrayFocusLook.vue";
import XrayFocusEnergyProblem from "./XrayFocusEnergyProblem.vue";
import XrayFocusBar from "./XrayFocusBar.vue";
import XrayFocusSide from "./XrayFocusSide.vue";
import XrayImpact from "./XrayImpact.vue";
import XrayProblem from "./XrayProblem.vue";
import XrayReadFailed from "./XrayReadFailed.vue";
import XrayRoute from "./XrayRoute.vue";
import XrayWalk from "./XrayWalk.vue";
import XrayZigbee2MqttRoutes from "./XrayZigbee2MqttRoutes.vue";

const props = defineProps<{ on: XrayFocusOn }>();
const t = useStrings();
const hass = useHass();
const route = useRoute();
const { view, problem, retrying, retry } = useXrayFocus(props.on);
const zigbee2mqttRoutes = useXrayZigbee2MqttRoutes();
// The picked device with its twins and what it is part of: its way home may
// be of any of them, and so may its Zigbee2MQTT.
const thing = computed(() =>
  read.value?.picked
    ? oneThing(read.value.picked.id, [
        ...(focus.value?.device ? [focus.value.device] : []),
        ...Object.values(focus.value?.others ?? {}),
      ])
    : [],
);
const { settings } = useSpookSettings();

const focus = computed(() => view.value?.focus);
const read = computed(() =>
  focus.value ? readFocus(focus.value, view.value?.overview) : undefined,
);
/** The way home as measured, next to the walk of the registry. */
const measured = computed(() =>
  focus.value ? readRoute(focus.value, read.value?.picked) : undefined,
);
/**
 * What its network says of it, like how its integration works and the
 * clients on it Home Assistant has no device for. The whole home: a device
 * can move rooms while the page is open.
 */
const {
  connections,
  problem: networkProblem,
  retrying: networkRetrying,
  retry: networkRetry,
} = useXrayConnections({ kind: "home" });
/** The device and its twins: one thing to its network. */
const itself = computed(() => {
  const device = focus.value?.device;
  return device
    ? new Set([device.id, ...(read.value?.twins ?? []).map((each) => each.id)])
    : undefined;
});
const network = computed(() =>
  itself.value && connections.value
    ? connections.value.devices.find((each) => itself.value!.has(each.id))
    : undefined,
);
/** How many are on it or behind it, as its network says. */
const behind = computed(() =>
  itself.value && connections.value
    ? onOrBehind(connections.value, itself.value)
    : undefined,
);
const now = useNow();
const language = computed(() => hass.value.language || "en");
const names = computed(() =>
  view.value ? focusNames(view.value.overview, t) : undefined,
);
const when = (at: string) => momentWords(at, hass.value);

const asked = computed(() => ("device_id" in props.on ? "device" : "entity"));

// A device offers the lenses that have a page for one; any other in the
// address shows its walk home, Rooms, the way a room does.
const deviceLens = useXrayPageLens("device");

// What wants a look, for the Problems lens and for the repair the page was
// opened from: one read of the whole home serves both. Rooms pays nothing.
const look = useXrayProblemsWhile(
  () =>
    deviceLens.value === "problems" ||
    typeof route.query[FROM_REPAIR] === "string",
);
const { key: fromKey, repair: fromRepair } = useFromRepair(look.problems);
const usesHere = computed(
  () => asked.value === "device" && deviceLens.value === "who_uses",
);

// What wants a look about the device, under Problems only. Read the way
// Rooms draws it: a twin as the device that stands for it.
const lookAt = computed(() => {
  const overview = view.value?.overview;
  if (deviceLens.value !== "problems") {
    return undefined;
  }
  const id = focus.value?.device?.id;
  if (!overview || !id) {
    return undefined;
  }
  const row = overview.devices.find((device) => device.id === id);
  if (!row) {
    return undefined;
  }
  return { leader: row.twin_of ?? row.id };
});

// Where the device's own look is not shown, outside Problems or without a
// row of its own, a failed read would only take the repair bar away without
// a word: say it there.
const fromRepairUnread = computed(
  () =>
    fromKey.value !== null &&
    (deviceLens.value !== "problems" || !lookAt.value) &&
    look.problem.value === "failed",
);

// What measures power and energy, in every lens: its power has a block of
// its own. Without an answer that block is not there; the rest of the page
// does not wait for it. A read that failed says so in its place, with the
// way to try again. Spook away or still starting is the page's to say.
const {
  energy,
  problem: energyProblem,
  retrying: energyRetrying,
  retry: energyRetry,
} = useXrayEnergy();
/** How the energy settings count the device, undefined for not at all. */
const counting = computed(() => {
  const device = focus.value?.device;
  if (!device || !view.value || !energy.value) {
    return undefined;
  }
  return focusCounting(device.id, view.value.overview, energy.value);
});
/**
 * A read of what measures that failed, said only on the page of a device
 * that measures power or energy: a door sensor has nothing to miss.
 */
const energyFailed = computed(() => {
  const device = focus.value?.device;
  return (
    energyProblem.value === "failed" &&
    !!device &&
    view.value !== undefined &&
    measuresPower(device.id, view.value.overview, hass.value)
  );
});
/** Whether its block has a Today, so whether Today's statistics are asked. */
const withToday = computed(() => {
  const device = focus.value?.device;
  return (
    !!device &&
    view.value !== undefined &&
    energy.value !== undefined &&
    hasToday(device.id, view.value.overview, energy.value)
  );
});

/**
 * What is always on of it, from the part inside its power: the side says
 * it too, without asking a second time.
 */
const alwaysOn = shallowRef<XrayAlwaysOnDevice>();

/** The whole home, in the view the person came from. */
const wholeHome = computed(() => ({
  path: "/xray",
  query: keptQuery(route.query),
}));

const toFocus = (id: string) => ({
  path: focusPath(id),
  query: keptQuery(route.query),
});

const areaRoute = (area: string | null) =>
  area === null ? "/xray/no-room" : `/xray/area/${encodeURIComponent(area)}`;

const title = computed(
  () => focus.value?.entity?.name ?? read.value?.picked?.name ?? "",
);

// On arrival the keyboard goes to the name of the thing, or to the heading
// that says it is not there, unless it is somewhere on purpose already. A
// link that brought it here is gone with the page it was on, and so is the
// lens switch when What uses it takes the page over, or gives it back.
const page = useTemplateRef<HTMLElement>("page");
watch(
  () => {
    if (!view.value) {
      return undefined;
    }
    if (!focus.value) {
      return "missing";
    }
    return usesHere.value ? "shown:who_uses" : "shown";
  },
  (state, before) => {
    if (!state || state === before) {
      return;
    }
    void nextTick(() => {
      const active = document.activeElement;
      if (active && active !== document.body && active.isConnected) {
        return;
      }
      page.value
        ?.querySelector<HTMLElement>("[data-xray-landing]")
        ?.focus({ preventScroll: true });
    });
  },
  { immediate: true, flush: "post" },
);

/**
 * What an entity says right now, the way Home Assistant shows it. Its own
 * name, without the device's: the device is named over the chips.
 */
const chip = (entityId: string, fallback: string) => {
  const state = hass.value.states[entityId];
  if (!state) {
    return { name: fallback, value: undefined, unavailable: false };
  }
  return {
    name: hass.value.formatEntityName(state, { type: "entity" }) || fallback,
    value: hass.value.formatEntityState(state),
    unavailable: state.state === "unavailable",
  };
};

const entities = computed(() => {
  const device = focus.value?.device;
  if (!device) {
    return [];
  }
  return device.entities.map((entity) => ({
    id: entity.entity_id,
    icon: entityIcon(entity.domain),
    area: undefined as string | undefined,
    ...chip(entity.entity_id, entity.name),
  }));
});

const elsewhere = computed(() => {
  const device = focus.value?.device;
  if (!device || !names.value) {
    return [];
  }
  return device.entities_elsewhere.map((entity) => ({
    id: entity.entity_id,
    icon: entityIcon(entity.domain),
    area: names.value!.area(entity.area),
    ...chip(entity.entity_id, entity.name),
  }));
});

/** The entity on its own, for one without a device. */
const lone = computed(() => {
  const entity = focus.value?.entity;
  if (!entity || focus.value?.device) {
    return undefined;
  }
  return {
    id: entity.entity_id,
    icon: entityIcon(entity.domain),
    ...chip(entity.entity_id, entity.name),
  };
});

const openEntity = (event: MouseEvent, entityId: string) => {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) {
    return;
  }
  if (openEntitySettingsInHomeAssistant(entityId)) {
    event.preventDefault();
  }
};

/** At most this many devices by name in a room behind it. */
const BEHIND_SHOWN = 24;

const behindLabel = (stop: FocusStop) =>
  stop.mark === "unreachable"
    ? t("xray.focus.behind.unreachable", { device: stop.name })
    : stop.mark === "low"
      ? t("xray.focus.behind.low", { device: stop.name })
      : stop.mark === "off"
        ? t("xray.focus.behind.off", { device: stop.name })
        : stop.name;
</script>

<template>
  <div ref="page" class="xray flex min-h-0 flex-1 flex-col" data-xray-page>
    <!-- The page's own read failed: the way back to the repair stays. -->
    <template v-if="problem">
      <div v-if="fromRepair" class="px-4 pt-4 sm:px-6">
        <XrayFromRepair :repair="fromRepair" />
      </div>
      <div
        v-else-if="fromKey !== null && look.problem.value === 'failed'"
        class="px-4 pt-4 sm:px-6"
      >
        <XrayReadFailed
          :text="t('xray.from_repair.failed')"
          :retrying="look.retrying.value"
          data-xray-from-repair-problem
          @retry="look.retry"
        />
      </div>
      <XrayProblem :problem="problem" :retrying="retrying" @retry="retry" />
    </template>

    <div
      v-else-if="!view"
      class="flex flex-1 flex-col items-center justify-center gap-4 px-6 py-16 text-center"
      role="status"
      data-xray-loading
    >
      <SpookGhost :light="!hass.themes.darkMode" mood="looking" :size="72" />
      <p class="text-sm text-muted">{{ t("xray.loading") }}</p>
    </div>

    <div
      v-else-if="!focus || !read || !names"
      class="mx-auto flex max-w-110 flex-1 flex-col items-center justify-center gap-3 px-6 py-16 text-center"
      data-xray-missing
    >
      <!-- Gone since the repair led here: the way back to it stays. -->
      <XrayFromRepair v-if="fromRepair" :repair="fromRepair" class="mb-4" />
      <XrayReadFailed
        v-else-if="fromKey !== null && look.problem.value === 'failed'"
        class="mb-4 text-left"
        :text="t('xray.from_repair.failed')"
        :retrying="look.retrying.value"
        data-xray-from-repair-problem
        @retry="look.retry"
      />
      <SpookGhost :light="!hass.themes.darkMode" mood="shrug" :size="72" />
      <h2
        class="font-display text-lg font-bold text-highlighted"
        tabindex="-1"
        data-xray-landing
      >
        {{ t(`xray.focus.missing.${asked}_title`) }}
      </h2>
      <p class="text-sm text-muted">{{ t("xray.focus.missing.text") }}</p>
      <UButton
        :to="wholeHome"
        icon="i-mdi-arrow-left"
        color="neutral"
        variant="outline"
        :label="t('xray.no_room.back')"
        class="mt-2"
      />
    </div>

    <XrayImpact
      v-else-if="usesHere && focus.device"
      :focus="focus"
      :device="focus.device"
      :overview="view.overview"
      :title="title"
    >
      <template #over>
        <XrayFromRepair v-if="fromRepair" :repair="fromRepair" />
        <XrayReadFailed
          v-if="fromRepairUnread"
          :text="t('xray.from_repair.failed')"
          :retrying="look.retrying.value"
          data-xray-from-repair-problem
          @retry="look.retry"
        />
      </template>
      <template v-if="fromRepair" #side>
        <XrayFromRepairSide :repair="fromRepair" />
      </template>
    </XrayImpact>

    <div v-else class="flex min-h-0 flex-1 flex-col lg:flex-row">
      <div
        class="xray-canvas xray-backdrop min-h-0 lg:min-w-0 lg:flex-1 lg:overflow-y-auto"
        data-xray-focus-main
      >
        <div class="flex flex-col gap-6 p-4 sm:p-6">
          <!--
            Where the keyboard lands: first on the page, so the next Tab
            goes on to the breadcrumb and the walk, not past them.
          -->
          <h2
            class="sr-only"
            tabindex="-1"
            data-xray-focus-heading
            data-xray-landing
          >
            {{ title }}
          </h2>
          <XrayFocusBar
            :focus="focus"
            :title="title"
            :lens="asked === 'device' ? deviceLens : undefined"
          />
          <XrayFromRepair v-if="fromRepair" :repair="fromRepair" />
          <XrayReadFailed
            v-if="fromRepairUnread"
            :text="t('xray.from_repair.failed')"
            :retrying="look.retrying.value"
            data-xray-from-repair-problem
            @retry="look.retry"
          />

          <template v-if="read.picked">
            <XrayRoute
              v-if="measured && measured.state !== 'not_read'"
              :route="measured"
              :device="read.picked.name"
              :picked="read.picked.id"
              :names="names"
              :language="language"
              :now="now"
              :when="when"
            />

            <!-- A device of Zigbee2MQTT: its routes come when asked. -->
            <XrayZigbee2MqttRoutes
              :routes="zigbee2mqttRoutes"
              :devices="thing"
            />

            <header
              v-if="measured && measured.state !== 'not_read'"
              class="mt-2 flex flex-col gap-1"
              data-xray-registry
            >
              <h3
                class="font-display text-lg font-bold text-(--xray-highlighted)"
              >
                {{ t("xray.focus.route.registry.title") }}
              </h3>
              <!-- Not for a way only tried: then nobody knows one that works. -->
              <p
                v-if="measured.state === 'home' || measured.state === 'short'"
                class="max-w-180 text-[13px] text-(--xray-muted)"
              >
                {{
                  t("xray.focus.route.registry.both", {
                    integration: measured.integration ?? "",
                  })
                }}
              </p>
            </header>

            <div
              class="flex items-center justify-between text-xs font-bold tracking-[0.09em] text-(--xray-dimmed) uppercase max-md:hidden"
              aria-hidden="true"
            >
              <span class="flex items-center gap-1.5">
                <UIcon name="i-mdi-arrow-left" class="size-3.5" />
                {{ t("xray.focus.home_side") }}
              </span>
              <span>{{ t("xray.focus.picked") }}</span>
            </div>
            <p
              class="text-xs font-bold tracking-[0.09em] text-(--xray-dimmed) uppercase md:hidden"
              aria-hidden="true"
            >
              {{ t("xray.focus.picked") }}
            </p>
            <XrayWalk :read="read" :names="names" :when="when" />
          </template>

          <section
            v-else-if="lone"
            class="xray-walk-card max-w-110"
            data-picked
            data-xray-focus-lone
          >
            <a
              :href="focus.pages.entities[lone.id]"
              class="xray-chip xray-focus-chip self-start"
              aria-current="page"
              :data-unavailable="lone.unavailable || undefined"
              @click="openEntity($event, lone.id)"
            >
              <UIcon :name="lone.icon" class="size-3.5 text-(--xray-muted)" />
              <span class="truncate">{{ lone.name }}</span>
              <b v-if="lone.value">{{ ` ${lone.value}` }}</b>
            </a>
            <p class="text-[13px] text-(--xray-muted)">
              {{ t("xray.focus.entity.no_device") }}
            </p>
          </section>

          <div class="grid gap-4 xl:grid-cols-2">
            <section
              v-if="focus.device"
              class="xray-focus-box"
              :aria-label="
                t('xray.focus.entities.label', { device: focus.device.name })
              "
              data-xray-focus-entities
            >
              <h3 class="xray-focus-box-title" aria-hidden="true">
                <UIcon name="i-mdi-shape-outline" class="size-3.5" />
                {{ t("xray.focus.entities.title", { count: entities.length }) }}
              </h3>
              <ul v-if="entities.length > 0" class="flex flex-wrap gap-2">
                <li v-for="entity in entities" :key="entity.id">
                  <a
                    :href="focus.pages.entities[entity.id]"
                    class="xray-chip xray-focus-chip"
                    :aria-current="
                      focus.entity?.entity_id === entity.id ? 'true' : undefined
                    "
                    :data-unavailable="entity.unavailable || undefined"
                    data-xray-entity
                    @click="openEntity($event, entity.id)"
                  >
                    <UIcon
                      :name="entity.icon"
                      class="size-3.5 text-(--xray-muted)"
                    />
                    <span class="truncate">{{ entity.name }}</span>
                    <b v-if="entity.value">{{ ` ${entity.value}` }}</b>
                  </a>
                </li>
              </ul>
              <p v-else class="text-[13px] text-(--xray-muted)">
                {{ t("xray.focus.entities.none") }}
              </p>

              <template v-if="elsewhere.length > 0">
                <h4 class="xray-focus-box-title mt-4">
                  {{
                    t("xray.focus.entities.elsewhere", {
                      count: elsewhere.length,
                    })
                  }}
                </h4>
                <ul class="flex flex-wrap gap-2">
                  <li v-for="entity in elsewhere" :key="entity.id">
                    <a
                      :href="focus.pages.entities[entity.id]"
                      class="xray-chip xray-focus-chip"
                      :aria-current="
                        focus.entity?.entity_id === entity.id
                          ? 'true'
                          : undefined
                      "
                      :data-unavailable="entity.unavailable || undefined"
                      @click="openEntity($event, entity.id)"
                    >
                      <UIcon
                        :name="entity.icon"
                        class="size-3.5 text-(--xray-muted)"
                      />
                      <span class="truncate">{{ entity.name }}</span>
                      <b v-if="entity.value">{{ ` ${entity.value}` }}</b>
                      <span class="text-xs text-(--xray-dimmed)">
                        {{ t("xray.focus.entities.in", { area: entity.area }) }}
                      </span>
                    </a>
                  </li>
                </ul>
              </template>

              <p
                v-if="focus.device.entities_not_shown > 0"
                class="mt-3 text-[12px] text-(--xray-dimmed)"
              >
                {{
                  t("xray.focus.entities.not_shown", {
                    count: focus.device.entities_not_shown,
                  })
                }}
              </p>
            </section>

            <section
              v-if="read.parts.length > 0"
              class="xray-focus-box"
              data-xray-focus-parts
            >
              <h3 class="xray-focus-box-title">
                <UIcon name="i-mdi-puzzle-outline" class="size-3.5" />
                {{ t("xray.focus.side.parts", { count: read.parts.length }) }}
              </h3>
              <ul class="flex flex-wrap gap-2">
                <li v-for="part in read.parts" :key="part.id">
                  <RouterLink
                    :to="toFocus(part.id)"
                    class="xray-chip xray-focus-chip"
                    :aria-label="behindLabel(part)"
                  >
                    <UIcon
                      :name="
                        part.mark === 'unreachable'
                          ? 'i-mdi-lan-disconnect'
                          : 'i-mdi-puzzle-outline'
                      "
                      class="size-3.5"
                      :class="
                        part.mark === 'unreachable'
                          ? 'text-(--xray-bad)'
                          : 'text-(--xray-muted)'
                      "
                    />
                    <span class="truncate">{{ part.name }}</span>
                  </RouterLink>
                </li>
              </ul>
            </section>
          </div>

          <!-- As wide as the box of what is on it, right above. -->
          <div
            v-if="counting && focus.device && energy"
            class="grid gap-4 xl:grid-cols-2"
          >
            <!-- Today's statistics are asked only when its Today shows. -->
            <XrayEnergyTodayFollow v-if="withToday" v-slot="follow">
              <XrayFocusEnergy
                :device-id="focus.device.id"
                :overview="view.overview"
                :energy="energy"
                :today="follow.today"
                @always-on="alwaysOn = $event"
              />
            </XrayEnergyTodayFollow>
            <XrayFocusEnergy
              v-else
              :device-id="focus.device.id"
              :overview="view.overview"
              :energy="energy"
              @always-on="alwaysOn = $event"
            />
          </div>
          <div v-else-if="energyFailed" class="grid gap-4 xl:grid-cols-2">
            <XrayFocusEnergyProblem
              :retrying="energyRetrying"
              @retry="energyRetry"
            />
          </div>

          <section
            v-if="read.behind.length > 0"
            :aria-label="
              t('xray.focus.side.through_it', { count: read.behindCount })
            "
            data-xray-focus-behind
          >
            <h3 class="xray-focus-box-title" aria-hidden="true">
              <UIcon name="i-mdi-access-point" class="size-3.5" />
              {{ t("xray.focus.side.through_it", { count: read.behindCount }) }}
            </h3>
            <div class="grid gap-3 md:grid-cols-2 2xl:grid-cols-3">
              <section
                v-for="group in read.behind"
                :key="group.area?.id ?? ''"
                class="xray-focus-room"
                :data-no-room="group.area === null || undefined"
                :aria-label="
                  t('xray.focus.side.room_count', {
                    area: group.area?.name ?? t('xray.room.door.no_room'),
                    count: group.devices.length,
                  })
                "
              >
                <header class="xray-walk-head mb-2.5" aria-hidden="true">
                  <span
                    class="truncate font-semibold text-(--xray-highlighted)"
                  >
                    {{ group.area?.name ?? t("xray.room.door.no_room") }}
                  </span>
                  <span
                    class="ms-auto shrink-0 text-[12px] text-(--xray-dimmed)"
                  >
                    {{
                      [group.floor?.name, group.devices.length]
                        .filter((each) => each !== undefined)
                        .join(" · ")
                    }}
                  </span>
                </header>
                <ul class="flex flex-wrap gap-1.5">
                  <li
                    v-for="stop in group.devices.slice(0, BEHIND_SHOWN)"
                    :key="stop.id"
                  >
                    <RouterLink
                      :to="toFocus(stop.id)"
                      class="xray-chip xray-focus-chip h-7! text-[12.5px]!"
                      :data-unavailable="
                        stop.mark === 'unreachable' || undefined
                      "
                      :aria-label="behindLabel(stop)"
                    >
                      <UIcon
                        v-if="stop.mark === 'unreachable'"
                        name="i-mdi-lan-disconnect"
                        class="size-3.5 text-(--xray-bad)"
                      />
                      <UIcon
                        v-else-if="stop.mark === 'low'"
                        name="i-mdi-battery-alert-variant-outline"
                        class="size-3.5 text-(--xray-warn)"
                      />
                      <UIcon
                        v-else-if="stop.mark === 'off'"
                        name="i-mdi-power-plug-off-outline"
                        class="size-3.5 text-(--xray-dimmed)"
                      />
                      <span class="truncate">{{ stop.name }}</span>
                    </RouterLink>
                  </li>
                  <li v-if="group.devices.length > BEHIND_SHOWN">
                    <RouterLink
                      :to="areaRoute(group.area?.id ?? null)"
                      class="xray-chip xray-focus-chip h-7! text-[12.5px]! text-(--xray-muted)!"
                    >
                      {{
                        t("xray.focus.behind.more", {
                          count: group.devices.length - BEHIND_SHOWN,
                        })
                      }}
                    </RouterLink>
                  </li>
                </ul>
              </section>
            </div>
          </section>
        </div>
      </div>

      <XrayFocusSide
        class="border-t border-default bg-default lg:w-85 lg:shrink-0 lg:overflow-y-auto lg:border-t-0 lg:border-l"
        :focus="focus"
        :read="read"
        :names="names"
        :when="when"
        :low-at="settings?.low_battery_level"
        :measured="measured"
        :language="language"
        :now="now"
        :counting="counting"
        :always-on="alwaysOn"
        :network="network"
        :behind="behind"
        :network-failed="networkProblem === 'failed'"
        :network-retrying="networkRetrying"
        @network-retry="networkRetry"
      >
        <template #look>
          <XrayFocusLook
            v-if="lookAt"
            :key="lookAt.leader"
            :leader="lookAt.leader"
            :problems="look.problems.value"
            :problem="look.problem.value"
            :retrying="look.retrying.value"
            :came-from="fromRepair ? fromKey : null"
            @retry="look.retry"
          />
          <XrayFromRepairSide v-if="fromRepair" :repair="fromRepair" />
        </template>
      </XrayFocusSide>
    </div>
  </div>
</template>
