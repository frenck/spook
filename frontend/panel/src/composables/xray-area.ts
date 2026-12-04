/**
 * One area in X-ray, followed live while its page shows it.
 *
 * Asks `spook/xray/area` for the room, and `spook/xray/overview` along for
 * the names of the floors and the other areas: the area's own answer has
 * their IDs only. Both cheap, see `xray-follow.ts`.
 *
 * Every change to the registries asks again, wherever it is: a light added
 * in another room, behind the bridge here, ticks for that room only, and
 * gives this one a new door. Those are rare. A state ticks often, so only
 * one that names this area, or an area a door leads to (what a door says
 * names the devices there), asks again.
 */
import type { HomeAssistant } from "@spook/shared/hass";
import { xrayArea, type XrayArea } from "@spook/shared/websocket/xray-area";
import {
  fetchXrayOverview,
  type XrayOverview,
} from "@spook/shared/websocket/xray-overview";
import type { XrayTick } from "@spook/shared/websocket/xray-subscribe";
import { useXrayFollow } from "./xray-follow";

/** The error code of an area that does not exist. */
const ERR_NOT_FOUND = "not_found";

const isNotFound = (error: unknown): boolean =>
  typeof error === "object" &&
  error !== null &&
  (error as { code?: unknown }).code === ERR_NOT_FOUND;

export interface XrayAreaView {
  /** The room, or undefined when there is no such area. */
  area: XrayArea | undefined;
  overview: XrayOverview;
}

/** Whether a tick changes what the page of this area shows. */
export const areaTickMatters = (
  areaId: string | null,
  tick: XrayTick,
  view: XrayAreaView | undefined,
): boolean => {
  // Nothing shown yet: no doors to match, and the answer on its way may be
  // from before this change.
  if (view === undefined || tick.changed.some((what) => what !== "states")) {
    return true;
  }

  const doors = new Set(view?.area?.links.map((link) => link.outside_area));
  return tick.areas.some((area) => area === areaId || doors.has(area));
};

export const useXrayArea = (areaId: string | null) => {
  const ask = async (hass: HomeAssistant): Promise<XrayAreaView> => {
    const [area, overview] = await Promise.all([
      xrayArea(hass, areaId).catch((error: unknown) => {
        if (isNotFound(error)) {
          return undefined;
        }
        throw error;
      }),
      fetchXrayOverview(hass),
    ]);
    return { area, overview };
  };

  const {
    answer: view,
    problem,
    retrying,
    retry,
  } = useXrayFollow(ask, (tick, current) =>
    areaTickMatters(areaId, tick, current),
  );
  return { view, problem, retrying, retry };
};
