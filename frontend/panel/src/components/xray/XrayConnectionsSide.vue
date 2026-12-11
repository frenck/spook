<script setup lang="ts">
/**
 * Beside the Connections lens: how the home talks, in words. Per network,
 * how many devices and how many weak, with the age of its oldest reading.
 * Then the routes of each Zigbee2MQTT, and the button that asks for them
 * (beside the list, the list shows them after its rows).
 * Then what part of the home has to say, like a room's ways in and out.
 * Then what I cannot see: a network I could not read, one that tells how
 * well, not which way.
 *
 * Beside the whole home, a network's weak ones are a button: it picks that
 * network, and the side lists its weak links, each a link to its device.
 */
import { computed, useTemplateRef } from "vue";
import { useRoute } from "vue-router";
import { useKeptFocus } from "../../composables/kept-focus";
import { useNow } from "../../composables/now";
import { useStrings } from "../../composables/strings";
import { keptQuery } from "../../composables/xray-lens";
import {
  useXrayZigbee2MqttRoutes,
  type XrayZigbee2MqttRoutesFollow,
} from "../../composables/xray-zigbee2mqtt-routes";
import { useHass } from "../../hass";
import type { Icon } from "../../spook-icons";
import type { Connections, Protocol } from "../../xray-connections";
import { WAY_ICONS } from "../../xray-connections-icons";
import {
  ageSentence,
  protocolName,
  weakDetail,
  weakSentence,
} from "../../xray-connections-words";
import { focusPath } from "../../xray-focus";
import { problemSentence } from "../../xray-route-words";
import SpookGhost from "../SpookGhost.vue";
import XrayZigbee2MqttRoutes from "./XrayZigbee2MqttRoutes.vue";
import type { SideWords } from "./xray-side-words";

const props = defineProps<{
  connections: Connections;
  /** Beside the list: no networks to pick there. */
  inList?: boolean;
  /** For part of the home, like a floor: its own words over the rest. */
  words?: SideWords;
  /** The list's own, which shows the routes after its rows, not here. */
  routes?: XrayZigbee2MqttRoutesFollow;
  /** Beside the whole home: a network's weak ones are a button. */
  picksWeak?: boolean;
  /** The network whose weak links the side lists, picked with that button. */
  weakOf?: Protocol;
  /** Beside a floor or room: the lines drawn there, not the whole home's. */
  lines?: readonly { protocol: string; from: { kind: string } }[];
}>();
const emit = defineEmits<{ weak: [network: Protocol]; all: [] }>();
const t = useStrings();
const hass = useHass();
const now = useNow();
const route = useRoute();

const language = computed(() => hass.value.language || "en");
// Once, when set up: the list hands its own, so nothing is fetched twice.
const routes = props.routes ?? useXrayZigbee2MqttRoutes();
/** A Zigbee2MQTT without routes yet, that the person may ask. */
const mayAskRoutes = computed(
  () =>
    routes.mayAsk.value &&
    routes.networks.value.some((network) => network.taken === null),
);

const weakDevices = computed(() =>
  props.connections.protocols.reduce((sum, each) => sum + each.weak, 0),
);

// A network without a device has no row: nothing of it to count. One I
// could not read still says so under what I cannot see.
const rows = computed(() =>
  props.connections.protocols
    .filter((summary) => summary.devices > 0)
    .map((summary) => ({
      ...summary,
      name: protocolName(summary.protocol, t),
      age: ageSentence(summary.measured, language.value, now.value, t),
      // Strength in words: weak ones counted, never "fine" without a reading.
      // A cable has no strength: nothing to count, and nothing missing.
      tail:
        summary.protocol === "wired"
          ? t("xray.focus.route.strength.cable")
          : summary.weak > 0
            ? t("xray.connections.side.weak", { count: summary.weak })
            : summary.rated === 0
              ? t("xray.focus.route.strength.unknown")
              : t("xray.connections.side.none_weak"),
    })),
);

// A device is counted by the network it is drawn on, a weak link by the
// network it runs over. A count without a link of its own would open an
// empty list: no button then, the count in words.
const weakNetworks = computed(
  () => new Set(props.connections.weak.map((way) => way.protocol)),
);

const weakRows = computed(() =>
  props.connections.weak
    .filter((way) => way.protocol === props.weakOf)
    .map((way) => ({
      way,
      sentence: weakSentence(way, t),
      detail: weakDetail(way, language.value, now.value, t),
    })),
);

// What goes takes the focus along when it had it: a weak row that turned
// strong, the button pressed that leaves for what it showed, the weak
// ones of a network whose links all turned strong. The focus goes on to
// the nearest thing that stays: the next weak row, then Back to all
// networks, then the network's weak ones it came from, then the side's
// title. Never lost to the page, and a focus elsewhere stays there.
const aside = useTemplateRef<HTMLElement>("aside");
useKeptFocus(aside, (gone) => {
  const find = (selector: string) =>
    aside.value?.querySelector<HTMLElement>(selector);
  const network = gone.closest<HTMLElement>("[data-xray-weak-of]")?.dataset
    .xrayWeakOf;
  return (
    (gone.closest("[data-xray-weak-row]")
      ? find("[data-xray-weak-row] a")
      : undefined) ??
    find("[data-xray-all-networks]") ??
    (network ? find(`[data-xray-show-weak="${network}"]`) : undefined) ??
    find("[data-xray-side-title]")
  );
});

interface Unseen {
  key: string;
  icon: Icon;
  title: string;
  text: string;
}

const unseen = computed((): Unseen[] => {
  const said: Unseen[] = [];
  for (const summary of props.connections.protocols) {
    for (const source of summary.problems) {
      said.push({
        key: `problem:${source.entry_id}`,
        icon: WAY_ICONS[summary.protocol],
        title: t("xray.connections.side.not_read", { network: source.title }),
        text: problemSentence(source, t),
      });
    }
  }
  // The whole home's lines start at a device by its ID; a floor's at an
  // end, a device's or a floor's elsewhere.
  const drawnFrom = new Set(
    (props.lines ?? props.connections.lines).flatMap((line) => {
      if (typeof line.from === "string") {
        return [line.from];
      }
      const id = (line.from as { id?: string }).id;
      return line.from.kind === "device" && id !== undefined ? [id] : [];
    }),
  );
  // A hub that keeps its own network, a bridge that only says whether it
  // reaches a device: beside the picture their lines to the hub say so
  // themselves. The list draws no line: there it is said here. So is a
  // device that has no line in the picture, like one whose hub is no
  // device here, a service like a cloud account. One that only listens,
  // like an RTS blind, has a note of its own, so it counts here as little
  // as it does for the hub.
  const listening = new Set(props.connections.listenOnly);
  for (const hub of props.connections.hidden) {
    const unlined = [...props.connections.devices.values()].filter(
      (device) =>
        device.way === "hub" &&
        device.hub === hub.id &&
        !drawnFrom.has(device.id) &&
        !listening.has(device.id),
    ).length;
    if (!props.inList && unlined === 0) {
      continue;
    }
    said.push({
      key: `hub:${hub.id}`,
      icon: WAY_ICONS.hub,
      title: t("xray.connections.side.hub", { hub: hub.name }),
      text: props.inList
        ? t("xray.connections.side.hub_text_list", { count: hub.devices })
        : t("xray.connections.side.hub_text_unlined", { count: unlined }),
    });
  }
  for (const bridge of props.connections.reachOnly) {
    const unsaid = props.inList
      ? bridge.devices
      : bridge.devices.filter((device) => !drawnFrom.has(device));
    if (unsaid.length === 0) {
      continue;
    }
    said.push({
      key: `reach_only:${bridge.entry_id}`,
      icon: WAY_ICONS.hub,
      title: t("xray.connections.side.reach_only", { network: bridge.title }),
      text: t("xray.connections.side.reach_only_text_list", {
        count: unsaid.length,
      }),
    });
  }
  if (props.connections.listenOnly.length > 0) {
    // How RTS works, never a problem: said as plainly as a fact.
    said.push({
      key: "listen_only",
      icon: WAY_ICONS.hub,
      title: t("xray.connections.side.listen_only", {
        count: props.connections.listenOnly.length,
      }),
      text: t("xray.connections.side.listen_only_text"),
    });
  }
  for (const summary of props.connections.protocols) {
    // Only a network that gave numbers gives how well without routes: one
    // that could not be read gave nothing, and says so above. The ghost may
    // have said it for all of them already. Beside the picture, a network
    // whose lines are drawn says it with those lines, like io-homecontrol's
    // to its box. The list draws none: there it is said, and never that
    // there is no line.
    if (
      props.words?.waysUnsaid ||
      summary.devices === 0 ||
      summary.routes ||
      !summary.heard ||
      (!props.inList &&
        (props.lines ?? props.connections.lines).some(
          (line) => line.protocol === summary.protocol,
        ))
    ) {
      continue;
    }
    const network = protocolName(summary.protocol, t);
    // Bluetooth and io-homecontrol have no mesh at all: their own words.
    // Only beside a picture without its lines does Bluetooth's title say
    // it has none.
    const own =
      summary.protocol === "bluetooth" || summary.protocol === "io_homecontrol";
    const ask = summary.protocol === "zigbee" && mayAskRoutes.value;
    const list = props.inList ? "_list" : "";
    said.push({
      key: `no_routes:${summary.protocol}`,
      icon: WAY_ICONS[summary.protocol],
      title:
        summary.protocol === "bluetooth" && !props.inList
          ? t("xray.connections.side.bluetooth")
          : t("xray.connections.side.no_routes", { network }),
      text: own
        ? t(`xray.connections.side.${summary.protocol}_text`)
        : ask
          ? t(`xray.connections.side.no_routes_text_ask${list}`)
          : t(`xray.connections.side.no_routes_text${list}`),
    });
  }
  const unread = [...props.connections.devices.values()].filter(
    (device) => device.way === "unread",
  ).length;
  if (unread > 0) {
    said.push({
      key: "unread",
      icon: WAY_ICONS.unread,
      title: t("xray.connections.side.unread", { count: unread }),
      text: t("xray.connections.side.unread_text"),
    });
  }
  return said;
});
</script>

<template>
  <aside
    ref="aside"
    class="flex flex-col gap-6 p-5 sm:p-6"
    data-xray-connections-side
  >
    <div>
      <h2
        class="font-display text-2xl font-bold tracking-tight text-highlighted"
        tabindex="-1"
        data-xray-side-title
      >
        {{ words?.title ?? t("xray.connections.side.title") }}
      </h2>
      <p class="mt-1 text-[13.5px] text-muted">
        {{
          words?.lead ??
          t("xray.connections.side.lead", {
            devices: connections.devices.size,
            networks: rows.length,
          })
        }}
      </p>
    </div>

    <div
      class="flex items-center gap-3.5 rounded-xl border border-default bg-muted p-4"
    >
      <SpookGhost :light="!hass.themes.darkMode" mood="happy" :size="58" />
      <p class="text-[13.5px] leading-snug text-default">
        {{
          words?.say ??
          (weakDevices > 0
            ? t("xray.connections.side.say_weak", { count: weakDevices })
            : t("xray.connections.side.say"))
        }}
      </p>
    </div>

    <section v-if="weakOf !== undefined" :data-xray-weak-of="weakOf">
      <UButton
        icon="i-mdi-arrow-left"
        color="neutral"
        variant="outline"
        size="sm"
        :label="t('xray.connections.side.all_networks')"
        data-xray-all-networks
        @click="emit('all')"
      />
      <h3
        class="mt-4 mb-1 text-xs font-bold tracking-[0.09em] text-dimmed uppercase"
      >
        {{
          t("xray.connections.side.weak_of", {
            network: protocolName(weakOf, t),
            count: weakRows.length,
          })
        }}
      </h3>
      <ul class="divide-y divide-default">
        <li
          v-for="row in weakRows"
          :key="row.way.key"
          :data-way="row.way.protocol"
          :data-xray-weak-row="row.way.device.id"
        >
          <RouterLink
            :to="{
              path: focusPath(row.way.device.id),
              query: keptQuery(route.query),
            }"
            class="-mx-2 block rounded-md px-2 py-2.5 text-[13px] leading-snug hover:bg-elevated/50 focus-visible:outline-2 focus-visible:outline-primary"
          >
            <span class="block text-default">
              <template v-for="(part, index) in row.sentence" :key="index">
                <strong
                  v-if="part.name"
                  class="font-semibold text-highlighted"
                  >{{ part.text }}</strong><template v-else>{{
                  part.text
                }}</template>
              </template>
            </span>
            <small class="block text-[12px] text-dimmed">
              {{ row.detail }}
            </small>
          </RouterLink>
        </li>
      </ul>
    </section>

    <section v-else-if="rows.length > 0">
      <h3
        class="mb-1 text-xs font-bold tracking-[0.09em] text-dimmed uppercase"
      >
        {{ t("xray.connections.side.per_network") }}
      </h3>
      <ul class="divide-y divide-default">
        <li
          v-for="row in rows"
          :key="row.protocol"
          class="flex items-start gap-2.5 py-2.5 text-[13px]"
          :data-way="row.protocol"
          :data-xray-network="row.protocol"
        >
          <UIcon
            :name="WAY_ICONS[row.protocol]"
            class="mt-0.5 size-4.5 shrink-0 text-(--xray-way)"
          />
          <span class="min-w-0 flex-1 leading-snug">
            <span class="font-semibold text-highlighted">{{ row.name }}</span>
            <span class="ms-1.5 text-muted">
              {{ t("xray.connections.side.devices", { count: row.devices }) }}
            </span>
            <span class="block text-[12px] text-dimmed">{{ row.age }}</span>
          </span>
          <UButton
            v-if="
              picksWeak &&
              row.weak > 0 &&
              row.protocol !== 'wired' &&
              weakNetworks.has(row.protocol)
            "
            class="-my-1 shrink-0 rounded-full text-[12px] font-semibold"
            color="warning"
            variant="outline"
            size="xs"
            trailing-icon="i-mdi-chevron-right"
            :aria-label="
              t('xray.connections.side.show_weak', {
                network: row.name,
                count: row.weak,
              })
            "
            :data-xray-show-weak="row.protocol"
            @click="emit('weak', row.protocol)"
          >
            {{ row.tail }}
          </UButton>
          <span
            v-else
            class="shrink-0 text-[12px]"
            :class="row.weak > 0 ? 'font-semibold text-warning' : 'text-dimmed'"
          >
            {{ row.tail }}
          </span>
        </li>
      </ul>
    </section>

    <XrayZigbee2MqttRoutes v-if="!inList" :routes="routes" />

    <!-- Part of the home, like a room: its own rows, after the networks. -->
    <slot />

    <section v-if="unseen.length > 0">
      <h3
        class="mb-1 text-xs font-bold tracking-[0.09em] text-dimmed uppercase"
      >
        {{ t("xray.connections.side.cannot_see") }}
      </h3>
      <ul class="divide-y divide-default">
        <li
          v-for="row in unseen"
          :key="row.key"
          class="flex items-start gap-3 py-3"
          :data-xray-unseen="row.key"
        >
          <span
            class="grid size-7.5 shrink-0 place-items-center rounded-lg bg-elevated text-muted"
          >
            <UIcon :name="row.icon" class="size-4" />
          </span>
          <span class="min-w-0 flex-1 text-[13px] leading-snug">
            <strong class="block font-semibold text-highlighted">
              {{ row.title }}
            </strong>
            <span class="text-muted">{{ row.text }}</span>
          </span>
        </li>
      </ul>
    </section>

    <p
      v-if="!inList"
      class="rounded-xl border border-dashed border-accented px-4 py-3 text-[12px] leading-snug text-dimmed"
    >
      <strong class="font-semibold text-muted">
        {{ t("xray.connections.side.pick") }}
      </strong>
      {{ t("xray.connections.side.pick_text") }}
    </p>
  </aside>
</template>
