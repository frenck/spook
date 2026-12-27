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
  // How it looks, for what is below All Logs.
  item?: TreeItem;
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
  logs: "Errors and Warnings",
};
const collapsibleStates: Record<Kind, TreeItemCollapsibleState> = {
  repairs: TreeItemCollapsibleState.Expanded,
  logs: TreeItemCollapsibleState.Collapsed,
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

type Look = { filters: Filters; grouping: RepairGrouping; now: number };
type MakeNode = (value: Omit<Node, "generation">) => Node;

function nodeMaker(generation: number): MakeNode {
  return (value) => {
    const locations = value.row ? reportedYaml(value.row) : [];
    return { ...value, generation, ...(locations.length && { locations }) };
  };
}

function reportedYaml({ type, item }: Row) {
  return type === "log"
    ? yamlLocations([...item.messages, item.exception])
    : yamlLocations([item.title, item.description ?? ""], item.location);
}

function repairRows(
  repairs: Repair[],
  grouping: RepairGrouping,
  node: MakeNode,
) {
  const row = (item: Repair) =>
    node({
      kind: "repairs",
      id: "repairs/" + item.key,
      row: { type: "repair", item },
    });
  if (grouping === "flat") return repairs.map(row);

  // The highest severity in each group determines its position, because
  // visibleRepairs has already sorted the leaves by severity.
  const groups = new Map<string, Node[]>();
  const nodes: Node[] = [];
  for (const item of repairs) {
    const severity = grouping === "severity" ? item.severity : undefined;
    const label = severity ? t(severityLabels[severity]) : objectLabel(item);
    const key = severity ?? label;
    const group = groups.get(key);
    if (group) {
      group.push(row(item));
      continue;
    }
    const rows = [row(item)];
    groups.set(key, rows);
    const id = "group/" + grouping + "/" + key;
    nodes.push(node({ kind: "repairs", id, label, severity, rows }));
  }
  return nodes;
}

function repairsNode(
  repairs: Snapshot["repairs"],
  { filters, grouping }: Look,
  node: MakeNode,
) {
  const root = { kind: "repairs", id: "repairs" } as const;
  if (repairs.status === "unavailable")
    return node({ ...root, unavailable: repairs.reason });

  const shown = visibleRepairs(repairs.items, filters);
  const rows = repairRows(shown, grouping, node);
  // Not when something is only hidden: then there is something after all.
  if (!repairs.items.length && !filtered(filters))
    rows.push(
      node({
        kind: "repairs",
        id: "repairs/quiet",
        quiet: t("Nothing haunting you right now"),
      }),
    );
  const summary = repairsSummary(repairs.items, shown, filters);
  return node({ ...root, summary, rows });
}

function logsNode(
  logs: Snapshot["logs"],
  { filters, now }: Look,
  node: MakeNode,
) {
  const root = { kind: "logs", id: "logs" } as const;
  if (logs.status === "unavailable")
    return node({ ...root, unavailable: logs.reason });

  const shown = visibleLogs(logs.items, filters, now);
  return node({
    ...root,
    summary: logsSummary(logs.items, shown.length),
    rows: shown.map((item) =>
      node({
        kind: "logs",
        id: "logs/" + item.key,
        row: { type: "log", item },
      }),
    ),
  });
}

export function diagnosticNodes(
  { repairs, logs }: Snapshot,
  look: Look & { generation: number },
) {
  const node = nodeMaker(look.generation);
  return [repairsNode(repairs, look, node), logsNode(logs, look, node)];
}

// An entry that is not in the list, like one from a line in a log.
export function entryNode(item: LogEntry, generation: number): Node {
  const row: Row = { type: "log", item };
  return nodeMaker(generation)({ kind: "logs", id: "entryOfLog", row });
}

export function groupItem(group: Node, filters: Filters) {
  const label = group.label ?? t(groupLabels[group.kind]);
  const empty = !group.rows?.length;
  const clear =
    group.kind === "repairs" && !!group.rows?.every(({ quiet }) => quiet);
  const item = new TreeItem(
    label,
    empty ? TreeItemCollapsibleState.None : collapsibleStates[group.kind],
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
  item.description = group.summary;
  if (empty && filtered(filters)) item.description = t("Nothing matches");
  else if (empty && group.kind === "logs")
    item.description = t("Nothing to report");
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
    arguments: [leaf.generation, leaf.id],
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
