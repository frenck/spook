<script setup lang="ts">
/**
 * The routes of each Zigbee2MQTT, and the button that asks for them.
 *
 * Zigbee2MQTT gives its routes only when asked, and asking keeps its
 * network busy for minutes. So nothing here asks by itself: a person
 * presses the button, reads the confirm, and only its "Ask now" sends the
 * request. Running, done and failed are said in a live region, so a screen
 * reader hears how it went without looking for it.
 */
import type { XrayZigbee2MqttNetwork } from "@spook/shared/websocket/xray-zigbee2mqtt-routes";
import { computed, nextTick, ref } from "vue";
import { useNow } from "../../composables/now";
import { useStrings } from "../../composables/strings";
import type { XrayZigbee2MqttRoutesFollow } from "../../composables/xray-zigbee2mqtt-routes";
import { useHass } from "../../hass";
import { momentWords } from "../../xray-focus-words";
import XrayReadFailed from "./XrayReadFailed.vue";

const props = defineProps<{
  routes: XrayZigbee2MqttRoutesFollow;
  /**
   * On the page of one device: the devices of that physical thing, its
   * twins and what it is part of. Only their network, without a heading.
   */
  devices?: readonly string[];
}>();
const t = useStrings();
const hass = useHass();
const now = useNow();

interface Row {
  network: XrayZigbee2MqttNetwork;
  name: string;
  /** Only with two networks or more: which one this is. */
  topic: string | null;
  running: boolean;
  /** What the row says, line by line. */
  lines: { text: string; warning: boolean }[];
}

const moment = (at: string) => momentWords(at, hass.value, now.value);

const nameOf = (bridge: string): string => {
  const device = hass.value.devices?.[bridge];
  return device?.name_by_user || device?.name || "Zigbee2MQTT";
};

const failureLine = (network: XrayZigbee2MqttNetwork): string | undefined => {
  const failure = network.failure;
  if (failure === null) {
    return undefined;
  }
  if (failure.reason === "timeout") {
    return t("xray.zigbee2mqtt_routes.failure.timeout", {
      minutes: failure.minutes ?? 0,
    });
  }
  if (failure.reason === "error") {
    return t("xray.zigbee2mqtt_routes.failure.error", {
      error: failure.error ?? "",
    });
  }
  return t("xray.zigbee2mqtt_routes.failure.unreadable");
};

/** The networks this block shows: all, or those of the device's page. */
const mine = (
  networks: readonly XrayZigbee2MqttNetwork[],
): XrayZigbee2MqttNetwork[] =>
  props.devices === undefined
    ? [...networks]
    : // The bridge itself is no device on its network, and its page
      // shows the row all the same.
      networks.filter((network) =>
        [network.bridge, ...network.devices].some((device) =>
          props.devices?.includes(device),
        ),
      );

const rows = computed((): Row[] => {
  return mine(props.routes.networks.value).map((network) => {
    const running =
      network.asking_since !== null ||
      props.routes.sending.value[network.bridge] === true;
    const lines: Row["lines"] = [];

    if (network.asking_since !== null) {
      lines.push({
        text: t("xray.zigbee2mqtt_routes.asking_since", {
          moment: moment(network.asking_since),
        }),
        warning: false,
      });
    } else {
      const failed = failureLine(network);
      if (failed !== undefined) {
        lines.push({ text: failed, warning: true });
      }
    }

    if (network.taken !== null) {
      lines.push({
        text: t("xray.zigbee2mqtt_routes.taken", {
          moment: moment(network.taken),
        }),
        warning: false,
      });
      if ((network.unanswered ?? 0) > 0) {
        lines.push({
          text: t("xray.zigbee2mqtt_routes.unanswered", {
            count: network.unanswered ?? 0,
          }),
          warning: false,
        });
      }
    } else if (lines.length === 0) {
      lines.push({
        text:
          props.devices === undefined
            ? t("xray.zigbee2mqtt_routes.never")
            : t("xray.zigbee2mqtt_routes.never_device"),
        warning: false,
      });
    }

    const unsent = props.routes.unsent.value[network.bridge];
    if (unsent !== undefined) {
      lines.push({
        text: t(`xray.zigbee2mqtt_routes.refused.${unsent}`),
        warning: true,
      });
    }

    return {
      network,
      name: nameOf(network.bridge),
      topic: props.routes.networks.value.length > 1 ? network.topic : null,
      running,
      lines,
    };
  });
});

// A failed read empties the list. Where the last one read had rows, it
// says so, with a way to read again: where it had none, there may be no
// Zigbee2MQTT at all.
const hadRows = computed(
  () => mine(props.routes.lastNetworks.value).length > 0,
);

/** The network the confirm asks about, null while it is closed. */
const confirming = ref<Row | null>(null);
const open = computed({
  get: () => confirming.value !== null,
  set: (value: boolean) => {
    if (!value) {
      confirming.value = null;
    }
  },
});
const notNow = ref<{ $el: HTMLElement } | null>(null);
/** The row's button, per bridge, to give focus back to. */
const buttons = new Map<string, HTMLElement>();
let returnTo: string | undefined;

const press = (row: Row) => {
  // While it runs, the button stays focusable and says so; pressing it
  // does nothing.
  if (row.running) {
    return;
  }
  returnTo = row.network.bridge;
  confirming.value = row;
};

// First focus on "Not now": a second Enter never sends a request.
const focusNotNow = (event: Event) => {
  event.preventDefault();
  notNow.value?.$el.focus();
};

// Back to the button that opened it, also when it reads "Asking now".
const focusButton = (event: Event) => {
  event.preventDefault();
  const bridge = returnTo;
  returnTo = undefined;
  void nextTick(() => {
    if (bridge !== undefined) {
      buttons.get(bridge)?.focus();
    }
  });
};

const askNow = () => {
  const row = confirming.value;
  confirming.value = null;
  if (row !== null) {
    void props.routes.ask(row.network.bridge);
  }
};

const keep = (bridge: string, button: unknown) => {
  const element = (button as { $el?: HTMLElement } | null)?.$el;
  if (element) {
    buttons.set(bridge, element);
  } else {
    buttons.delete(bridge);
  }
};
</script>

<template>
  <section
    v-if="rows.length > 0 || (routes.failed.value && hadRows)"
    data-xray-zigbee2mqtt-routes
  >
    <h3
      v-if="devices === undefined"
      class="mb-1 text-xs font-bold tracking-[0.09em] text-dimmed uppercase"
    >
      {{ t("xray.zigbee2mqtt_routes.title") }}
    </h3>
    <XrayReadFailed
      v-if="routes.failed.value"
      class="py-2.5"
      :text="t('xray.zigbee2mqtt_routes.failed')"
      :retrying="routes.retrying.value"
      data-xray-zigbee2mqtt-failed
      @retry="routes.retry"
    />
    <ul v-else class="divide-y divide-default">
      <li
        v-for="row in rows"
        :key="row.network.bridge"
        class="flex flex-wrap items-start gap-x-2.5 gap-y-2 py-2.5 text-[13px]"
        :data-xray-zigbee2mqtt-network="row.network.bridge"
      >
        <span class="min-w-0 flex-1 basis-40 leading-snug">
          <span
            :id="`xray-zigbee2mqtt-${row.network.bridge}`"
            class="font-semibold text-highlighted"
            >{{ row.name }}</span
          >
          <!-- On a line of its own: next to a long name it broke after "on". -->
          <span v-if="row.topic" class="block text-[12px] text-muted">
            {{ t("xray.zigbee2mqtt_routes.on_topic", { topic: row.topic }) }}
          </span>
          <span role="status" class="block">
            <span
              v-for="line in row.lines"
              :key="line.text"
              class="block text-[12px]"
              :class="line.warning ? 'text-warning' : 'text-dimmed'"
            >
              {{ line.text }}
            </span>
          </span>
        </span>
        <UButton
          v-if="routes.mayAsk.value"
          :ref="(button) => keep(row.network.bridge, button)"
          size="sm"
          color="neutral"
          variant="outline"
          class="shrink-0"
          :aria-disabled="row.running ? 'true' : undefined"
          :class="row.running ? 'cursor-not-allowed opacity-60' : ''"
          :aria-describedby="`xray-zigbee2mqtt-${row.network.bridge}`"
          data-xray-zigbee2mqtt-ask
          @click="press(row)"
        >
          {{
            row.running
              ? t("xray.zigbee2mqtt_routes.asking")
              : row.network.taken === null
                ? t("xray.zigbee2mqtt_routes.ask")
                : t("xray.zigbee2mqtt_routes.ask_again")
          }}
        </UButton>
      </li>
    </ul>

    <UModal
      v-model:open="open"
      :title="
        t('xray.zigbee2mqtt_routes.confirm.title', {
          network: confirming?.name ?? '',
        })
      "
      :description="t('xray.zigbee2mqtt_routes.confirm.body')"
      :close="false"
      :content="{
        onOpenAutoFocus: focusNotNow,
        onCloseAutoFocus: focusButton,
      }"
    >
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton
            ref="notNow"
            color="neutral"
            variant="ghost"
            data-confirm-cancel
            @click="open = false"
          >
            {{ t("xray.zigbee2mqtt_routes.confirm.not_now") }}
          </UButton>
          <UButton color="primary" data-confirm @click="askNow">
            {{ t("xray.zigbee2mqtt_routes.confirm.ask_now") }}
          </UButton>
        </div>
      </template>
    </UModal>
  </section>
</template>
