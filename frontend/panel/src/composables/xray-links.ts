/**
 * The real links of the whole home, followed live while the Connections
 * lens shows them. Only then: Rooms never asks for them.
 *
 * Asks `spook/xray/links` again on every tick that says `links`, whatever
 * areas it names. A network that loaded or went, or a hop between nodes
 * without a device, ticks without an area, and the whole home shows all of
 * it. A device that came or went asks too: a link names its device by ID.
 * See `xray-follow.ts`.
 *
 * Not floors or areas: a link names devices, never where they are. A room
 * renamed comes with the overview, which follows every tick, and the
 * icons and lines are drawn from it. A device moved does ask: its tick
 * says `devices`, the same as one that came or went, and asking once too
 * often is cheaper than a line to a device that is gone.
 *
 * Asking reads what the networks hold right now. It never makes one look
 * again sooner.
 */
import { fetchXrayLinks } from "@spook/shared/websocket/xray-links";
import type { XrayTick } from "@spook/shared/websocket/xray-subscribe";
import { useXrayFollow } from "./xray-follow";

/** What a tick says changed that changes the links the page shows. */
const LINKS_CHANGE = new Set(["links", "devices"]);

/** Whether a tick changes what the Connections lens shows of the links. */
export const linksMatter = (tick: XrayTick): boolean =>
  tick.changed.some((what) => LINKS_CHANGE.has(what));

export const useXrayLinks = () => {
  const {
    answer: links,
    problem,
    retrying,
    retry,
  } = useXrayFollow(fetchXrayLinks, linksMatter);

  return { links, problem, retrying, retry };
};
