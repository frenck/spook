/**
 * One automation or script in X-ray, followed live while its page shows it.
 *
 * Asks `spook/xray/reach` for the place, and `spook/xray/overview` along
 * for the rooms, floors and hubs it has by ID only. Asks again on the same
 * ticks as the What uses it lens, see `usesMatter`: what it touches, where
 * those are and what they connect through all change with those.
 */
import type { HomeAssistant } from "@spook/shared/hass";
import { isNotFound } from "@spook/shared/websocket/command";
import {
  fetchXrayOverview,
  type XrayOverview,
} from "@spook/shared/websocket/xray-overview";
import {
  fetchXrayReach,
  type XrayReach,
} from "@spook/shared/websocket/xray-reach";
import { useXrayFollow } from "./xray-follow";
import { usesMatter } from "./xray-uses";

export interface XrayPlaceView {
  /** The place, or undefined when there is no such automation or script. */
  reach: XrayReach | undefined;
  overview: XrayOverview;
  /**
   * The key of a script, which its traces go by, like Home Assistant's
   * own list of scripts: the registry has it, its state does not.
   */
  scriptKey: string | undefined;
}

/** A script's key from the entity registry, undefined when it has none. */
const scriptKeyOf = async (
  hass: HomeAssistant,
  entityId: string,
): Promise<string | undefined> => {
  try {
    const entry = await hass.callWS<{ unique_id?: string | null }>({
      type: "config/entity_registry/get",
      entity_id: entityId,
    });
    return entry.unique_id ?? undefined;
  } catch {
    // No entry, no trace to open: the page only leaves the button out.
    return undefined;
  }
};

export const useXrayPlace = (placeId: string) => {
  const ask = async (hass: HomeAssistant): Promise<XrayPlaceView> => {
    const [reach, overview, scriptKey] = await Promise.all([
      fetchXrayReach(hass, placeId).catch((error: unknown) => {
        if (isNotFound(error)) {
          return undefined;
        }
        throw error;
      }),
      fetchXrayOverview(hass),
      placeId.startsWith("script.")
        ? scriptKeyOf(hass, placeId)
        : Promise.resolve(undefined),
    ]);
    return { reach, overview, scriptKey };
  };

  const {
    answer: view,
    problem,
    retrying,
    retry,
  } = useXrayFollow(ask, usesMatter);
  return { view, problem, retrying, retry };
};
