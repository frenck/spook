/**
 * What uses one device, followed live while its page shows the What uses it
 * lens. Only then: the walk home never asks for it.
 *
 * Asks `spook/xray/impact` again on the same ticks as the counts of the
 * whole home, see `usesMatter`: what uses it, which twins it has and what
 * reaches it through an area, floor or label all change with those.
 */
import { fetchXrayImpact } from "@spook/shared/websocket/xray-impact";
import { useXrayFollow } from "./xray-follow";
import { usesMatter } from "./xray-uses";

export const useXrayImpact = (deviceId: string) => {
  const {
    answer: impact,
    problem,
    retrying,
    retry,
  } = useXrayFollow((hass) => fetchXrayImpact(hass, deviceId), usesMatter);

  return { impact, problem, retrying, retry };
};
