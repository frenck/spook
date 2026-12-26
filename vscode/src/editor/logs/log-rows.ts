import {
  ThemeColor,
  ThemeIcon,
  TreeItem,
  TreeItemCollapsibleState,
} from "vscode";

import { t } from "../../i18n.ts";
import { accessible } from "../accessibility.ts";
import type { Node } from "../diagnostics/diagnostics-tree.ts";
import type { HomeLog, LogGroup } from "./home-logs.ts";

const icons: Record<LogGroup, string> = {
  home: "home",
  apps: "package",
  system: "server",
  rare: "server",
};

function nodeOf(id: string, generation: number, item: TreeItem): Node {
  item.id = id;
  return { kind: "logs", id, generation, item };
}

function groupItem(label: string) {
  return new TreeItem(label, TreeItemCollapsibleState.Collapsed);
}

function notThere(label: string, reason: string) {
  const item = new TreeItem(label);
  item.description = reason;
  item.tooltip = reason;
  item.iconPath = new ThemeIcon("circle-slash");
  item.accessibilityInformation = accessible(label, reason);
  return item;
}

function logItem(log: HomeLog, generation: number) {
  if (log.missing) return notThere(log.name, log.missing);
  const item = new TreeItem(log.name);
  item.command = {
    command: "spook.openLog",
    title: t("Open Log"),
    arguments: [log, generation],
  };
  item.iconPath = log.failed
    ? new ThemeIcon("error", new ThemeColor("problemsErrorIcon.foreground"))
    : new ThemeIcon(icons[log.group]);
  const state = log.failed ? t("Stopped with an error") : undefined;
  item.description = state;
  item.accessibilityInformation = accessible(log.name, state);
  return item;
}

// Its rows come when the person opens it.
export function allLogsNode(generation: number) {
  const item = groupItem(t("All Logs"));
  item.iconPath = new ThemeIcon("list-flat");
  return nodeOf("allLogs", generation, item);
}

export function homeLogNodes(logs: HomeLog[], generation: number) {
  const rowsOf = (some: HomeLog[]) =>
    some.map((log) =>
      nodeOf("allLogs/" + log.source, generation, logItem(log, generation)),
    );

  const rows = rowsOf(logs.filter(({ group }) => group !== "rare"));
  const rare = rowsOf(logs.filter(({ group }) => group === "rare"));
  if (rare.length) {
    const more = nodeOf("allLogs/more", generation, groupItem(t("More…")));
    rows.push({ ...more, rows: rare });
  }
  return rows;
}

export function noListNode(reason: string, generation: number) {
  const item = notThere(t("Unavailable"), reason);
  return nodeOf("allLogs/failed", generation, item);
}
