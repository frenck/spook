/**
 * What X-ray says about the way home as measured, in whole sentences: each
 * hop as a screen reader hears it, how strong in one word for the pill,
 * how old the route is, and what I tell beside it.
 */
import { timeAgo } from "@spook/shared/time";
import type {
  XrayLinkSource,
  XrayLinkStrength,
} from "@spook/shared/websocket/xray-focus";
import type { Translate } from "./composables/strings";
import { believableAt, type RouteHop, type RouteRead } from "./xray-route";

/**
 * The words of a strength: null is "no reading", never fine. `none` is
 * where a message did not get there only on a hop it was tried over.
 * Anywhere else it is a reading, like link quality 0 in a table or a
 * Bluetooth device under -100 dBm: too weak, which may still be heard.
 * A cable has no strength at all: nothing is missing, it is a cable.
 */
const strengthKey = (
  strength: XrayLinkStrength,
  tried: boolean,
  protocol?: string,
): string => {
  if (strength === "none" && !tried) {
    return "too_weak";
  }
  if (strength === null && protocol === "wired") {
    return "cable";
  }
  return strength ?? "unknown";
};

/** How strong a hop is, in one word, for its pill. */
export const strengthWord = (
  strength: XrayLinkStrength,
  t: Translate,
  tried = false,
  protocol?: string,
): string =>
  t(`xray.focus.route.strength.${strengthKey(strength, tried, protocol)}`);

/**
 * One hop, as one sentence: who talks to whom, whether that is sure or
 * worked out, and how strong. Every word the pill and the line carry.
 */
export const hopSentence = (hop: RouteHop, t: Translate): string => {
  const values = {
    from: hop.from.name,
    to: hop.to.name,
    strength: t(
      `xray.focus.route.said.${strengthKey(hop.strength, hop.tried, hop.protocol)}`,
    ),
  };
  if (hop.tried) {
    return t("xray.focus.route.hop_tried", values);
  }
  return hop.probably
    ? t("xray.focus.route.hop_probably", values)
    : t("xray.focus.route.hop", values);
};

/**
 * How old the route is: since a moment when it is known exactly, at least
 * that old when it is not, and that I do not know when nobody does, or a
 * moment of any hop cannot be believed. Each hop on its own: a moment in
 * the future is never the oldest, and would be lost on the way.
 */
export const measuredWords = (
  read: Pick<RouteRead, "measured" | "hops">,
  language: string,
  now: Date,
  t: Translate,
): string => {
  const at = believableAt(read.measured, now);
  const doubted = read.hops.some(
    (hop) => believableAt(hop.measured, now) === null,
  );
  if (at === null || doubted) {
    return t("xray.focus.route.age.unknown");
  }
  const when = timeAgo(at, language, now);
  return read.measured.exact
    ? t("xray.focus.route.age.exact", { when })
    : t("xray.focus.route.age.at_least", { when });
};

/**
 * The problems I have a sentence for: the `PROBLEMS` of
 * `xray_links/link.py`. A newer one reads as could not read.
 */
const PROBLEMS = [
  "not_loaded",
  "could_not_read",
  "link_quality_off",
  "server_too_old",
  "not_listening",
  "bridge_too_old",
  "hub_unreachable",
];

/** A network that could not be read, in its own sentence. */
export const problemSentence = (
  source: XrayLinkSource,
  t: Translate,
): string => {
  const problem = PROBLEMS.includes(source.problem ?? "")
    ? source.problem!
    : "could_not_read";
  return t(`xray.links.problems.${problem}`, { integration: source.title });
};

/**
 * What I tell of the route beside the ghost: only what the data says. How
 * many steps, and how many are weak or too weak. A route that arrived has
 * no hop a message did not get over: its `none` is a reading.
 */
export const routeSummary = (read: RouteRead, t: Translate): string[] => {
  if (read.hops.length === 0) {
    return [];
  }
  // No steps home to count: none arrived.
  if (read.state === "tried") {
    return [t("xray.focus.route.say.tried")];
  }

  const said = [t("xray.focus.route.say.steps", { count: read.hops.length })];
  if (read.weak > 0) {
    said.push(t("xray.focus.route.say.weak", { count: read.weak }));
  }
  if (read.none > 0) {
    said.push(t("xray.focus.route.say.too_weak", { count: read.none }));
  }
  return said;
};
