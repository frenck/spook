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
};

function objectLabel(item: Repair) {
  if (item.objectLabel) return item.objectLabel;
  return item.integration
    ? "Integration · " + item.integration
    : "Other repairs";
}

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
        const label = severity ? severityLabels[severity] : objectLabel(item);
        const existing = groups.get(label);
        if (existing) children = existing;
        else {
          children = [];
          groups.set(label, children);
          rows.push(
            node({
              kind: "repairs",
              id: "group/" + grouping + "/" + label,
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
    roots.push(
      node({
        kind: "repairs",
        id: "repairs",
        summary: repairsSummary(repairs.items, shown.length, filters),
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

function accessible(...parts: (string | undefined)[]) {
  return { label: parts.filter(Boolean).join(", ").replaceAll(" · ", ", ") };
}

export function groupItem(group: Node, filters: Filters) {
  const label = group.label ?? groupLabels[group.kind];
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
  if (group.label) {
    const count = group.rows?.length ?? 0;
    item.description = String(count);
    item.accessibilityInformation = accessible(
      label,
      count + (count === 1 ? " repair" : " repairs"),
    );
    item.iconPath = group.severity
      ? severityIcon(group.severity)
      : new ThemeIcon("folder");
    return item;
  }
  item.contextValue =
    group.kind === "repairs" ? "spook.repairsGroup" : "spook.logsGroup";
  if (group.unavailable) {
    item.description = "Unavailable";
    item.accessibilityInformation = accessible(label, item.description);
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
  item.accessibilityInformation = accessible(label, item.description);
  return item;
}

export function rowItem(leaf: Node) {
  const { row } = leaf;
  if (!row) return new TreeItem("Unavailable");
  const label = row.type === "repair" ? row.item.title : logTitle(row.item);
  const item = new TreeItem(label);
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
    item.accessibilityInformation = accessible(
      repair.severity,
      label,
      item.description,
    );
    item.tooltip = repairTooltip(repair);
    item.contextValue =
      (repair.link ? "spook.repairWithLink" : "spook.repair") + suffix;
    item.iconPath = repair.ignored
      ? new ThemeIcon("eye-closed")
      : severityIcon(repair.severity);
    return item;
  }
  const now = Date.now();
  item.description = logDescription(row.item, now);
  item.accessibilityInformation = accessible(
    row.item.level,
    label,
    logDescription(row.item, now, true),
  );
  item.tooltip = logTooltip(row.item);
  item.contextValue = "spook.logEntry" + suffix;
  item.iconPath = severityIcon(logSeverity(row.item.level));
  return item;
}
