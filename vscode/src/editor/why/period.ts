import { window } from "vscode";

import type { Remote } from "../../connection/session.ts";
import { countText, t } from "../../i18n.ts";
import { homeMoment, typedMoment } from "../home-time.ts";

// What to look at: the last hours, or around a moment. For an entity it is
// how it is now, or how it was at that moment.
export type Period = { hours?: number; at?: string };

export const lastDay: Period = { hours: 24 };

export function hoursText(hours: number) {
  return hours % 24 || hours === 24
    ? countText(hours, "Last {0} hour", "Last {0} hours")
    : countText(hours / 24, "Last {0} day", "Last {0} days");
}

// The moment as it was typed: without a zone, so in the time of the home.
export function atText(remote: Remote, at: string) {
  const time = Date.parse(at);
  return /(?:Z|[+-]\d\d:\d\d)$/.test(at) && Number.isFinite(time)
    ? homeMoment(remote, time)
    : at.slice(0, 16).replace("T", " ");
}

async function askMoment(remote: Remote) {
  const wrong = () =>
    t(
      "Type a time that has been, like 23:14, or a date with it, like 2026-12-20 23:14.",
    );
  const typed = await window.showInputBox({
    title: t("Around What Time?"),
    prompt: t("The time of your home, like 23:14 or 2026-12-20 23:14."),
    placeHolder: "23:14",
    ignoreFocusOut: true,
    validateInput: (value) =>
      !value.trim() || typedMoment(remote, value) ? undefined : wrong(),
  });
  return typed ? typedMoment(remote, typed) : undefined;
}

export async function choosePeriod(
  remote: Remote,
  automation: boolean,
  keepDays: number | undefined,
): Promise<Period | undefined> {
  type Item = { label: string; description?: string; period?: Period };
  const moment: Item = { label: t("Around a Moment…") };
  const items: Item[] = [];
  if (automation) {
    const days = [1, 3, 7].filter((days) => !keepDays || days < keepDays);
    for (const count of days)
      items.push({
        label: hoursText(count * 24),
        period: { hours: count * 24 },
      });
    // Without a recorder there are only kept runs, of any age.
    if (keepDays)
      items.push({
        label: hoursText(keepDays * 24),
        description: t("All the recorder keeps"),
        period: { hours: keepDays * 24 },
      });
  } else items.push({ label: t("Now"), period: {} });
  items.push(moment);

  const picked = await window.showQuickPick(items, {
    title: automation ? t("How Far Back?") : t("At What Moment?"),
  });
  if (!picked) return;
  if (picked.period) return picked.period;
  const at = await askMoment(remote);
  return at ? { at } : undefined;
}
