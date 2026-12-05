/**
 * One thing in X-ray, followed live while its page shows it.
 *
 * Asks `spook/xray/focus` for the thing, and `spook/xray/overview` along
 * for the names of the areas and floors that the focus has by ID only, like
 * where a device connecting through it is. Both cheap, see `xray-follow.ts`.
 *
 * Every change to the registries asks again: a device moved anywhere can
 * change the way home. A state or a real link ticks often, so only one that
 * names an area something on this page is in asks again.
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
import { devicesBehind } from "../xray-focus";
import { useXrayFollow } from "./xray-follow";

export interface XrayFocusView {
  /** The thing, or undefined when there is no such device or entity. */
  focus: XrayFocus | undefined;
  overview: XrayOverview;
}

/**
 * The areas a state change there can change the page of a focus: of what
 * it shows, null for no room, and of everything behind a hub on its way.
 * Those are not on the page, but whether they still report says whether
 * that hub is the likely cause.
 */
export const areasShown = (
  focus: XrayFocus,
  overview?: XrayOverview,
): Set<string | null> => {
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

  if (overview) {
    const areaOf = new Map<string, string>();
    for (const area of overview.areas) {
      for (const device of area.devices) {
        areaOf.set(device, area.id);
      }
    }
    const onTheWay = focus.way_home.map((step) => step.to);
    for (const device of devicesBehind(overview, onTheWay)) {
      areas.add(areaOf.get(device.id) ?? null);
    }
  }
  return areas;
};

/** What a tick says changed only where it names the areas of. */
const LOCAL_CHANGES = new Set(["states", "links"]);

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
  // States tick often, links after every scan of a network: only one about
  // an area something on this page is in asks again. The devices on the
  // measured route are among the others, so a hop of it is too.
  if (tick.changed.some((what) => !LOCAL_CHANGES.has(what))) {
    return true;
  }

  // A page that reads a network of its device asks again on every link
  // tick. A network that loaded or went, or a hop between nodes without a
  // device, ticks without a room, and a tick that comes in one with a
  // state tick carries that one's rooms: by its rooms, this page can not
  // tell.
  if (tick.changed.includes("links") && view.focus.route_sources.length > 0) {
    return true;
  }

  const shown = areasShown(view.focus, view.overview);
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
