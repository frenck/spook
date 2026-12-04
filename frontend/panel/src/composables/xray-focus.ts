/**
 * One thing in X-ray, followed live while its page shows it.
 *
 * Asks `spook/xray/focus` for the thing, and `spook/xray/overview` along
 * for the names of the areas and floors that the focus has by ID only, like
 * where a device connecting through it is. Both cheap, see `xray-follow.ts`.
 *
 * Every change to the registries asks again: a device moved anywhere can
 * change the way home. A state ticks often, so only one that names an area
 * something on this page is in asks again.
 */
import type { HomeAssistant } from "@spook/shared/hass";
import { isNotFound } from "@spook/shared/websocket/command";
import {
  xrayFocus,
  type XrayFocus,
  type XrayFocusOn,
} from "@spook/shared/websocket/xray-focus";
import {
  fetchXrayOverview,
  type XrayOverview,
} from "@spook/shared/websocket/xray-overview";
import type { XrayTick } from "@spook/shared/websocket/xray-subscribe";
import { useXrayFollow } from "./xray-follow";

export interface XrayFocusView {
  /** The thing, or undefined when there is no such device or entity. */
  focus: XrayFocus | undefined;
  overview: XrayOverview;
}

/** The areas of everything the page of a focus shows, null for no room. */
export const areasShown = (focus: XrayFocus): Set<string | null> => {
  const areas = new Set<string | null>();
  areas.add(focus.area?.id ?? null);
  if (focus.device) {
    areas.add(focus.device.area);
    for (const entity of focus.device.entities_elsewhere) {
      areas.add(entity.area);
    }
  }
  for (const other of Object.values(focus.others)) {
    areas.add(other.area);
  }
  return areas;
};

/** Whether a tick changes what the page of a focus shows. */
export const focusTickMatters = (
  tick: XrayTick,
  view: XrayFocusView | undefined,
): boolean => {
  // Nothing shown yet, or nothing there: the answer on its way may be from
  // before this change, and a device that was missing may be back.
  if (view?.focus === undefined) {
    return true;
  }
  if (tick.changed.some((what) => what !== "states")) {
    return true;
  }

  const shown = areasShown(view.focus);
  return tick.areas.some((area) => shown.has(area));
};

export const useXrayFocus = (on: XrayFocusOn) => {
  const ask = async (hass: HomeAssistant): Promise<XrayFocusView> => {
    const [focus, overview] = await Promise.all([
      xrayFocus(hass, on).catch((error: unknown) => {
        if (isNotFound(error)) {
          return undefined;
        }
        throw error;
      }),
      fetchXrayOverview(hass),
    ]);
    return { focus, overview };
  };

  const {
    answer: view,
    problem,
    retrying,
    retry,
  } = useXrayFollow(ask, focusTickMatters);
  return { view, problem, retrying, retry };
};
