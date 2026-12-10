/**
 * The routes X-ray asked Zigbee2MQTT for, followed live, and the one way to
 * ask for them again.
 *
 * Reads `spook/xray/zigbee2mqtt_routes` once the subscription is there, and
 * again on every tick that says `zigbee2mqtt_routes` or `devices`. Reading
 * sends nothing to Zigbee2MQTT. Asking does, and only `ask` asks: the
 * confirm a person answered with "Ask now" is its only caller. Never on a
 * mount, a reconnect, a retry or a tick. A retry reads the list again, and
 * nothing more.
 */
import {
  askXrayZigbee2MqttRoutes,
  fetchXrayZigbee2MqttRoutes,
  refusalOf,
  type XrayZigbee2MqttNetwork,
  type XrayZigbee2MqttRefusal,
} from "@spook/shared/websocket/xray-zigbee2mqtt-routes";
import type { XrayTick } from "@spook/shared/websocket/xray-subscribe";
import { computed, ref, shallowRef, watch } from "vue";
import { useHass } from "../hass";
import { useXrayFollow } from "./xray-follow";

/** What a tick says changed that changes the networks. */
const ROUTES_CHANGE = new Set(["zigbee2mqtt_routes", "devices"]);

/** Whether a tick changes the Zigbee2MQTT networks or their routes. */
export const routesMatter = (tick: XrayTick): boolean =>
  tick.changed.some((what) => ROUTES_CHANGE.has(what));

/**
 * Why the last press sent nothing: a refusal of the backend, or `unsent`
 * when the command itself failed, like a connection that dropped.
 */
export type XrayZigbee2MqttUnsent = XrayZigbee2MqttRefusal | "unsent";

/** A record without one key. */
const without = <Value>(
  record: Record<string, Value>,
  key: string,
): Record<string, Value> =>
  Object.fromEntries(Object.entries(record).filter(([each]) => each !== key));

export const useXrayZigbee2MqttRoutes = () => {
  const hass = useHass();
  const { answer, problem, retrying, retry } = useXrayFollow(
    fetchXrayZigbee2MqttRoutes,
    routesMatter,
  );
  /** The list could not be read: it follows nothing until a retry. */
  const failed = computed(() => problem.value === "failed");
  /**
   * The networks of the last list read, kept while a read failed: where
   * they showed, the failure is said, with Try again.
   */
  const lastNetworks = shallowRef<XrayZigbee2MqttNetwork[]>([]);
  watch(
    answer,
    (read) => {
      if (read !== undefined) {
        lastNetworks.value = read.networks;
      }
    },
    { immediate: true },
  );

  /** The networks, empty until the first answer, or while Spook is away. */
  const networks = computed(
    (): XrayZigbee2MqttNetwork[] => answer.value?.networks ?? [],
  );
  /** Per bridge: the press of this page that has no answer yet. */
  const sending = ref<Record<string, boolean>>({});
  /** Per bridge: why the last press of this page sent nothing. */
  const unsent = ref<Record<string, XrayZigbee2MqttUnsent>>({});

  /** Only an administrator may ask: the backend refuses anyone else. */
  const mayAsk = computed(() => hass.value.user?.is_admin === true);

  /** Puts a network the backend answered with in place of the one shown. */
  const show = (network: XrayZigbee2MqttNetwork) => {
    const shown = answer.value;
    if (shown === undefined) {
      return;
    }
    answer.value = {
      networks: shown.networks.map((each) =>
        each.bridge === network.bridge ? network : each,
      ),
    };
  };

  /**
   * Asks Zigbee2MQTT for its routes: the one request X-ray sends to a
   * network. Only for the confirm's "Ask now".
   */
  const ask = async (bridge: string): Promise<void> => {
    if (sending.value[bridge]) {
      return;
    }

    sending.value = { ...sending.value, [bridge]: true };
    unsent.value = without(unsent.value, bridge);
    try {
      // Asked in another tab already, this answers that request: shown
      // the same, as running since its moment.
      show(await askXrayZigbee2MqttRoutes(hass.value, bridge));
    } catch (error) {
      unsent.value = {
        ...unsent.value,
        [bridge]: refusalOf(error) ?? "unsent",
      };
    } finally {
      sending.value = without(sending.value, bridge);
    }
  };

  return {
    networks,
    lastNetworks,
    sending,
    unsent,
    mayAsk,
    ask,
    failed,
    retrying,
    retry,
  };
};

export type XrayZigbee2MqttRoutesFollow = ReturnType<
  typeof useXrayZigbee2MqttRoutes
>;
