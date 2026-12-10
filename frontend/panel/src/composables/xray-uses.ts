/**
 * How many places use each thing and each area, followed live while the
 * What uses it lens shows it. Only then: Rooms never asks for it.
 *
 * Asks `spook/xray/usage_counts` again on a tick that says `usages`: an
 * automation, script, scene, group, helper, template or dashboard came,
 * went or changed. And on one that says `devices`: the counts are by the
 * device that stands for a physical thing, and a twin that came or went
 * can change which one that is. And on one that says `entities`, `areas`
 * or `floors`: an entity moved to another device, room or label, or an
 * area moved to another floor, is reached by other places.
 * Asking once too often is cheaper than a count on a device that is gone.
 * See `xray-follow.ts`.
 */
import { fetchXrayUsageCounts } from "@spook/shared/websocket/xray-usage-counts";
import type { XrayTick } from "@spook/shared/websocket/xray-subscribe";
import { useXrayFollow } from "./xray-follow";

/** What a tick says changed that changes the counts the page shows. */
const USES_CHANGE = new Set([
  "usages",
  "devices",
  "entities",
  "areas",
  "floors",
]);

/** Whether a tick changes what the What uses it lens shows. */
export const usesMatter = (tick: XrayTick): boolean =>
  tick.changed.some((what) => USES_CHANGE.has(what));

export const useXrayUses = () => {
  const {
    answer: counts,
    problem,
    retrying,
    retry,
  } = useXrayFollow(fetchXrayUsageCounts, usesMatter);

  return { counts, problem, retrying, retry };
};
