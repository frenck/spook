import { type QuickPickItem, QuickPickItemKind, window } from "vscode";

import { t } from "../../i18n.ts";
import { type HomeClock, homeClockNotice, homeFormat } from "../home-time.ts";
import { keepsSource, keepsText } from "./keep-more-runs.ts";
import { limitedText, runIcon, type RunItem } from "./run-list.ts";
import type { RunMatch } from "./run-matches.ts";
import { type Run, runDuration, runTimestamp } from "./trace-data.ts";

// With a run to open, or with how many runs Home Assistant keeps of it now.
type RunChoice = QuickPickItem & { match?: RunMatch; keeps?: number };

export function runDescription(home: HomeClock, run: Run) {
  return [runTimestamp(home, run), runDuration(run)]
    .filter(Boolean)
    .join(" · ");
}

function runChoices(home: HomeClock, matches: RunMatch[]) {
  const day = homeFormat(home, { dateStyle: "full" });
  const items: RunChoice[] = [];
  let previous: string | undefined;
  for (const match of matches) {
    const { run } = match;
    const label = day.format(run.start);
    if (label !== previous) {
      items.push({ label, kind: QuickPickItemKind.Separator });
      previous = label;
    }
    items.push({
      label: `$(${runIcon(match)}) ` + t(run.outcome),
      description: runDescription(home, run),
      detail: run.trigger,
      match,
    });
  }
  return items;
}

// What goes below the oldest run: a way to keep more of them.
export function keepMoreChoices(
  domain: RunItem["domain"],
  keeps: number,
  managed: boolean,
): RunChoice[] {
  const kept = keepsText(domain, keeps);
  return [
    { label: "", kind: QuickPickItemKind.Separator },
    managed
      ? {
          label: "$(add) " + t("Keep More Runs…"),
          detail: kept,
          keeps,
          alwaysShow: true,
        }
      : {
          label: "$(go-to-file) " + t("Open YAML File"),
          detail: kept + " " + keepsSource(),
          keeps,
          alwaysShow: true,
        },
  ];
}

export function pickRun(
  home: HomeClock,
  { matches, limited }: { matches: RunMatch[]; limited: boolean },
  texts: { title: string; placeHolder: string },
  last: RunChoice[] = [],
) {
  const items = runChoices(home, matches);
  if (limited)
    items.push({
      label: limitedText(matches.length),
      kind: QuickPickItemKind.Separator,
    });
  return window.showQuickPick([...items, ...last], {
    title: texts.title,
    placeHolder: [texts.placeHolder, homeClockNotice(home)]
      .filter(Boolean)
      .join(" · "),
    matchOnDescription: true,
    matchOnDetail: true,
  });
}
