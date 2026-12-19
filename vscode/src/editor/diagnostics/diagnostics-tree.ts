import {
  ThemeColor,
  ThemeIcon,
  TreeItem,
  TreeItemCollapsibleState,
} from "vscode";
import { yamlLocations, type YamlLocation } from "./locations.ts";
import {
  filtered,
  integrationPage,
  logDescription,
  logSeverity,
  logsSummary,
  logTitle,
  logTooltip,
  repairDescription,
  repairsSummary,
  repairTooltip,
  visibleLogs,
  visibleRepairs,
  type Filters,
  type LogEntry,
  type Repair,
  type Severity,
  type Snapshot,
} from "./diagnostics-model.ts";

export type Kind = "repairs" | "logs";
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
  unavailable?: string;
};

const groupLabels: Record<Kind, string> = {
  repairs: "Repairs",
  logs: "Recent logs",
};
const tones: Record<Severity, string> = {
  critical: "problemsErrorIcon.foreground",
  error: "problemsErrorIcon.foreground",
  warning: "problemsWarningIcon.foreground",
};

function severityIcon(severity: Severity) {
  return new ThemeIcon(
    severity === "warning" ? "warning" : "error",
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
    roots.push(
      node({
        kind: "repairs",
        id: "repairs",
        summary: repairsSummary(repairs.items, shown.length, filters),
        rows: shown.map((item) =>
          node({
            kind: "repairs",
            id: "repairs/" + item.key,
            row: { type: "repair", item },
          }),
        ),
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
  const label = groupLabels[group.kind];
  const empty = !group.rows?.length;
  const item = new TreeItem(
    label,
    empty
      ? TreeItemCollapsibleState.None
      : group.kind === "repairs"
        ? TreeItemCollapsibleState.Expanded
        : TreeItemCollapsibleState.Collapsed,
  );
  item.id = group.id;
  item.contextValue =
    group.kind === "repairs" ? "spook.repairsGroup" : "spook.logsGroup";
  if (group.unavailable) {
    item.description = "Unavailable";
    item.tooltip = group.unavailable + " Refresh to try again.";
    item.iconPath = new ThemeIcon("circle-slash");
    return item;
  }
  item.iconPath = new ThemeIcon(
    empty ? "pass" : group.kind === "repairs" ? "tools" : "output",
  );
  item.description = empty
    ? filtered(filters)
      ? "Nothing matches"
      : group.kind === "repairs"
        ? "All clear"
        : "Nothing to report"
    : group.summary;
  return item;
}

export function rowItem(leaf: Node) {
  const { row } = leaf;
  if (!row) return new TreeItem("Unavailable");
  const item = new TreeItem(
    row.type === "repair" ? row.item.title : logTitle(row.item),
  );
  item.id = leaf.id;
  item.command = {
    command: "spook.showDiagnostic",
    title: "Show Details",
    arguments: [leaf.generation, leaf.kind, leaf.id],
  };
  const suffix =
    (leaf.locations ? ".yaml" : "") +
    (rowIntegration(row) ? integrationSuffix : "");
  if (row.type === "repair") {
    const { item: repair } = row;
    item.description = repairDescription(repair);
    item.tooltip = repairTooltip(repair);
    item.contextValue =
      (repair.link ? "spook.repairWithLink" : "spook.repair") + suffix;
    item.iconPath = repair.ignored
      ? new ThemeIcon("eye-closed")
      : severityIcon(repair.severity);
    return item;
  }
  item.description = logDescription(row.item, Date.now());
  item.tooltip = logTooltip(row.item);
  item.contextValue = "spook.logEntry" + suffix;
  item.iconPath = severityIcon(logSeverity(row.item.level));
  return item;
}
