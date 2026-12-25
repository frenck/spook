import {
  ThemeColor,
  ThemeIcon,
  TreeItem,
  TreeItemCollapsibleState,
} from "vscode";

import { countText, locale, t } from "../../i18n.ts";
import { accessible } from "../accessibility.ts";
import {
  filtered,
  type Filters,
  integrationPage,
  levelLabel,
  logDescription,
  type LogEntry,
  logSeverity,
  logsSummary,
  logTitle,
  logTooltip,
  type Repair,
  repairDescription,
  repairsSummary,
  repairTooltip,
  type Severity,
  severityLabel,
  type Snapshot,
  visibleLogs,
  visibleRepairs,
} from "./diagnostics-model.ts";
import { type YamlLocation, yamlLocations } from "./locations.ts";

export type Kind = "repairs" | "logs";
export type RepairGrouping = "flat" | "severity" | "object";
type Row = { type: "repair"; item: Repair } | { type: "log"; item: LogEntry };
export type Node = {
  kind: Kind;
  id: string;
  generation: number;
  // Present on a group, absent on a row.
  rows?: Node[];
  row?: Row;
  locations?: YamlLocation[];
  summary?: string;
  label?: string;
  // One dry line for a home without repairs.
  quiet?: string;
  severity?: Severity;
  unavailable?: string;
};

const groupLabels: Record<Kind, string> = {
  repairs: "Repairs",
  logs: "Recent logs",
};
const severityLabels: Record<Severity, string> = {
  critical: "Critical",
  error: "Errors",
  warning: "Warnings",
  note: "Notes",
};

function objectLabel(item: Repair) {
  if (item.objectLabel) return item.objectLabel;
  return item.integration
    ? t("Integration") + " · " + item.integration
    : t("Other repairs");
}

const tones: Record<Severity, string> = {
  critical: "problemsErrorIcon.foreground",
  error: "problemsErrorIcon.foreground",
  warning: "problemsWarningIcon.foreground",
  note: "problemsInfoIcon.foreground",
};

const severityIcons: Record<Severity, string> = {
  critical: "error",
  error: "error",
  warning: "warning",
  note: "info",
};

function severityIcon(severity: Severity) {
  return new ThemeIcon(
    severityIcons[severity],
    new ThemeColor(tones[severity]),
  );
}

// Rows with a page in Home Assistant for their integration say so in their
// context value, so the menu only offers that page where there is one.
const integrationSuffix = ".integration";

export function rowIntegration(row: Row) {
  return integrationPage(row.item.integration);
}

export function diagnosticNodes(
  snapshot: Snapshot,
  filters: Filters,
  generation: number,
  now = Date.now(),
  grouping: RepairGrouping = "flat",
) {
  const roots: Node[] = [];
  function node(value: Omit<Node, "generation">) {
    const result: Node = { ...value, generation };

    const row = value.row;
    if (row) {
      const locations =
        row.type === "log"
          ? yamlLocations([...row.item.messages, row.item.exception])
          : yamlLocations(
              [row.item.title, row.item.description ?? ""],
              row.item.location,
            );
      if (locations.length) result.locations = locations;
    }
    return result;
  }

  const { repairs, logs } = snapshot;
  if (repairs.status === "ready") {
    const shown = visibleRepairs(repairs.items, filters);
    const rows: Node[] = [];
    // The highest severity in each group determines its position, because
    // visibleRepairs has already sorted the leaves by severity.
    const groups = new Map<string, Node[]>();
    for (const item of shown) {
      let children = rows;
      if (grouping !== "flat") {
        const severity = grouping === "severity" ? item.severity : undefined;
        const label = severity
          ? t(severityLabels[severity])
          : objectLabel(item);
        const key = severity ?? label;
        const existing = groups.get(key);
        if (existing) children = existing;
        else {
          children = [];
          groups.set(key, children);
          rows.push(
            node({
              kind: "repairs",
              id: "group/" + grouping + "/" + key,
              label,
              severity,
              rows: children,
            }),
          );
        }
      }
      children.push(
        node({
          kind: "repairs",
          id: "repairs/" + item.key,
          row: { type: "repair", item },
        }),
      );
    }
    // Not when something is only hidden: then there is something after all.
    if (!repairs.items.length && !filtered(filters))
      rows.push(
        node({
          kind: "repairs",
          id: "repairs/quiet",
          quiet: t("Nothing haunting you right now"),
        }),
      );
    roots.push(
      node({
        kind: "repairs",
        id: "repairs",
        summary: repairsSummary(repairs.items, shown, filters),
        rows,
      }),
    );
  } else {
    roots.push(
      node({
        kind: "repairs",
        id: "repairs",
        unavailable: repairs.reason,
      }),
    );
  }
  if (logs.status === "ready") {
    const shown = visibleLogs(logs.items, filters, now);
    roots.push(
      node({
        kind: "logs",
        id: "logs",
        summary: logsSummary(logs.items, shown.length),
        rows: shown.map((item) =>
          node({
            kind: "logs",
            id: "logs/" + item.key,
            row: { type: "log", item },
          }),
        ),
      }),
    );
  } else {
    roots.push(node({ kind: "logs", id: "logs", unavailable: logs.reason }));
  }
  return roots;
}

export function groupItem(group: Node, filters: Filters) {
  const label = group.label ?? t(groupLabels[group.kind]);
  const empty = !group.rows?.length;
  const clear =
    group.kind === "repairs" && !!group.rows?.every(({ quiet }) => quiet);
  const item = new TreeItem(
    label,
    empty
      ? TreeItemCollapsibleState.None
      : group.kind === "repairs"
        ? TreeItemCollapsibleState.Expanded
        : TreeItemCollapsibleState.Collapsed,
  );
  item.id = group.id;
  if (group.label) {
    const count = group.rows?.length ?? 0;
    item.description = count.toLocaleString(locale);
    item.accessibilityInformation = accessible(
      label,
      group.severity === "note"
        ? countText(count, "{0} note", "{0} notes")
        : countText(count, "{0} repair", "{0} repairs"),
    );
    item.iconPath = group.severity
      ? severityIcon(group.severity)
      : new ThemeIcon("folder");
    return item;
  }
  item.contextValue =
    group.kind === "repairs" ? "spook.repairsGroup" : "spook.logsGroup";
  if (group.unavailable) {
    item.description = t("Unavailable");
    item.accessibilityInformation = accessible(label, item.description);
    item.tooltip = group.unavailable + t(" Refresh to try again.");
    item.iconPath = new ThemeIcon("circle-slash");
    return item;
  }
  item.iconPath = new ThemeIcon(
    empty || clear ? "pass" : group.kind === "repairs" ? "tools" : "output",
  );
  item.description = empty
    ? filtered(filters)
      ? t("Nothing matches")
      : group.kind === "repairs"
        ? group.summary
        : t("Nothing to report")
    : group.summary;
  item.accessibilityInformation = accessible(label, item.description);
  return item;
}

export function quietItem(node: Node) {
  const item = new TreeItem(node.quiet ?? "");
  item.id = node.id;
  return item;
}

export function rowItem(leaf: Node) {
  const { row } = leaf;
  if (!row) return new TreeItem(t("Unavailable"));
  const label = row.type === "repair" ? row.item.title : logTitle(row.item);
  const item = new TreeItem(label);
  item.id = leaf.id;
  item.command = {
    command: "spook.showDiagnostic",
    title: t("Show Details"),
    arguments: [leaf.generation, leaf.kind, leaf.id],
  };
  const suffix =
    (leaf.locations ? ".yaml" : "") +
    (rowIntegration(row) ? integrationSuffix : "");
  if (row.type === "repair") {
    const { item: repair } = row;
    item.description = repairDescription(repair);
    item.accessibilityInformation = accessible(
      severityLabel(repair.severity).toLocaleLowerCase(locale),
      label,
      item.description,
    );
    item.tooltip = repairTooltip(repair);
    item.contextValue =
      (repair.link ? "spook.repairWithLink" : "spook.repair") + suffix;
    item.iconPath = repair.ignored
      ? new ThemeIcon("bell-slash")
      : severityIcon(repair.severity);
    return item;
  }
  const now = Date.now();
  item.description = logDescription(row.item, now);
  item.accessibilityInformation = accessible(
    levelLabel(row.item.level),
    label,
    logDescription(row.item, now, true),
  );
  item.tooltip = logTooltip(row.item);
  item.contextValue = "spook.logEntry" + suffix;
  item.iconPath = severityIcon(logSeverity(row.item.level));
  return item;
}
