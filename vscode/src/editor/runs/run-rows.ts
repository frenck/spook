import { ThemeIcon, TreeItem, TreeItemCollapsibleState } from "vscode";

import { type Away, wasState } from "../../connection/away.ts";
import type { Remote } from "../../connection/session.ts";
import { countText, listText, locale, t } from "../../i18n.ts";
import { accessible } from "../accessibility.ts";
import { homeMoment } from "../home-time.ts";
import { keepsSource, keepsText } from "./keep-more-runs.ts";
import { type Fold, runIcon, type RunItem, type RunRow } from "./run-list.ts";
import type { RunMatch } from "./run-matches.ts";
import { runDuration, runTimestamp } from "./trace-data.ts";

// Below the oldest run of one item. Spook can only change it for what Home
// Assistant manages itself, not for what is in a file.
export type KeepsRow = {
  kind: "keeps";
  item: RunItem;
  key: string;
  keeps: number;
  managed: boolean;
};

export type Row = Fold | RunRow | KeepsRow | { kind: "note"; label: string };

// The home the rows are of, and how the list shows them now.
type RowContext = {
  home: Remote;
  away?: Away;
  nameOf: (item: RunItem) => string;
  isOpen: (fold: Fold) => boolean;
};

export function rowItem(row: Row, context?: RowContext) {
  if (row.kind === "note") return new TreeItem(row.label);
  if (row.kind === "keeps") return keepsItem(row);
  if (!context) return new TreeItem("");
  return row.kind === "fold" ? foldItem(row, context) : runItem(row, context);
}

function outcomeText({ run }: RunMatch, away?: Away) {
  // Every other outcome is recorded, so it stays true.
  return wasState(t(run.outcome), run.outcome === "Running" && !!away);
}

function runItem(row: RunRow, { home, away, nameOf }: RowContext) {
  const { match, folded } = row;
  const { run } = match;
  const name = nameOf(match);
  const outcome = outcomeText(match, away);
  const duration = runDuration(run);

  const item = new TreeItem(folded ? outcome : name);
  item.id = "run/" + match.id + "/" + run.id;
  item.contextValue = "spook.recordedRun";
  item.description = [
    !folded && outcome,
    homeMoment(home, run.start),
    duration,
    folded && run.trigger,
  ]
    .filter(Boolean)
    .join(" · ");
  const details = [
    name,
    name !== match.id && match.id,
    outcome,
    runTimestamp(home, run),
    duration ??
      (run.outcome === "Running" ? undefined : t("Duration unavailable")),
    run.trigger ?? t("Trigger unavailable"),
  ].filter(Boolean);
  item.tooltip = details.join("\n");
  item.accessibilityInformation = accessible(...details);
  item.iconPath = new ThemeIcon(runIcon(match));
  item.command = {
    command: "spook.openRecordedRun",
    title: t("Open Recorded Run"),
    arguments: [row],
  };
  return item;
}

function foldItem(fold: Fold, { home, away, nameOf, isOpen }: RowContext) {
  const { id } = fold.item;
  const name = nameOf(fold.item);
  const item = new TreeItem(
    name,
    isOpen(fold)
      ? TreeItemCollapsibleState.Expanded
      : TreeItemCollapsibleState.Collapsed,
  );
  item.id = "fold/" + id;
  item.contextValue = "spook.foldedRuns";
  item.description = countText(
    fold.runs.length,
    "{0} time, last at {1}",
    "{0} times, last at {1}",
    homeMoment(home, fold.runs[0].run.start),
  );

  const counts = new Map<string, number>();
  for (const match of fold.runs) {
    const outcome = outcomeText(match, away);
    counts.set(outcome, (counts.get(outcome) ?? 0) + 1);
  }
  const breakdown = listText(
    Array.from(
      counts,
      ([label, count]) => label + " ×" + count.toLocaleString(locale),
    ),
  );
  const details = [name, name !== id && id, item.description, breakdown];
  item.tooltip = details.filter(Boolean).join("\n");
  item.accessibilityInformation = accessible(...details);
  item.iconPath = new ThemeIcon("history");
  return item;
}

function keepsItem(row: KeepsRow) {
  const sentence = keepsText(row.item.domain, row.keeps);
  if (row.managed) {
    const title = t("Keep More Runs…");
    const item = new TreeItem(title);
    item.description = item.tooltip = sentence;
    item.accessibilityInformation = accessible(title, sentence);
    item.iconPath = new ThemeIcon("add");
    item.command = {
      command: "spook.keepMoreRuns",
      title,
      arguments: [row],
    };
    return item;
  }

  const item = new TreeItem(sentence);
  item.tooltip = keepsSource();
  item.accessibilityInformation = accessible(sentence, item.tooltip);
  item.command = {
    command: "spook.editRunDocument",
    title: t("Open YAML File"),
    arguments: [row],
  };
  return item;
}
