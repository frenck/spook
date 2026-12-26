import { wasState } from "../../connection/away.ts";
import { agoText, t } from "../../i18n.ts";
import { mapping } from "../../protocol/values.ts";
import type { DocumentKind } from "../drafts/draft.ts";
import { type HomeClock, homeMoment } from "../home-time.ts";

// What an automation or a script is doing, as far as the home said.
export type Activity = {
  state?: string;
  // Only automations count their runs. A script is on while it runs.
  busy?: boolean;
  // Null is the home saying that it never ran. Undefined is not knowing.
  ran?: string | null;
};

// A home clock can run a little ahead of this one.
const clockDifference = 5 * 60_000;

// Only has what is in the attributes, so it can also be a part of the whole.
export function runsReported(attributes: unknown): Activity {
  if (!mapping(attributes)) return {};
  const { current, last_triggered: ran } = attributes;
  return {
    ...(typeof current === "number" && { busy: current > 0 }),
    ...((typeof ran === "string" || ran === null) && { ran }),
  };
}

// The one word that matters more than when it last ran.
export function activityWord(kind: DocumentKind, { state, busy }: Activity) {
  if (state === "unavailable") return t("Unavailable");
  if (kind === "script") return state === "on" ? t("Running") : undefined;
  if (kind !== "automation") return;
  if (state === "off") return t("Off");
  return state === "on" && busy ? t("Running") : undefined;
}

function lastRun({ ran }: Activity, now: number) {
  const at = ran ? Date.parse(ran) : NaN;
  return at <= now + clockDifference ? at : undefined;
}

// What a row says. `away` when this is from before a lost connection.
export function activityText(
  home: HomeClock,
  kind: DocumentKind,
  activity: Activity,
  away = false,
  now = Date.now(),
) {
  const word = activityWord(kind, activity);
  if (word) return wasState(word, away);

  const at = lastRun(activity, now);
  return at === undefined || away
    ? lastRunText(home, activity, away, now)
    : agoText(at, now);
}

// The moment itself. Unlike how long ago it was, this stays true.
export function lastRunText(
  home: HomeClock,
  activity: Activity,
  away = false,
  now = Date.now(),
) {
  const at = lastRun(activity, now);
  if (at === undefined)
    return activity.ran === null && !away ? t("Never ran") : undefined;

  // It may have run since the home went away, but it did run then.
  const moment = homeMoment(home, at, now);
  return away ? t("Ran {0}", moment) : t("Last ran: {0}", moment);
}
