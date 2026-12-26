import { type QuickPickItem, window } from "vscode";

import { compareText, countText, t } from "../../i18n.ts";
import { domainName } from "../home/domain-names.ts";
import {
  filtered,
  type Filters,
  filterSummary,
  integrationOptions,
  type LogPeriod,
  logPeriodCounts,
  logPeriods,
  noFilters,
  type Snapshot,
  visibleLogs,
  visibleRepairs,
} from "./diagnostics-model.ts";
import type { RepairGrouping } from "./diagnostics-tree.ts";

type FilterList = {
  readonly filters: Filters;
  readonly grouping: RepairGrouping;
  readonly snapshot: Snapshot | undefined;
  // Another number means another home. An answer about the old one is ignored.
  readonly generation: number;
  show(filters: Filters, grouping?: RepairGrouping): void;
};

const groupingLabels: Record<RepairGrouping, string> = {
  flat: "No grouping",
  object: "By object",
  severity: "By severity",
};

type PeriodChoice = QuickPickItem & { period?: LogPeriod };
async function filterByTime(list: FilterList) {
  const expected = list.generation;
  const choices: PeriodChoice[] = [
    { label: t("Any time") },
    ...(Object.keys(logPeriods) as LogPeriod[]).map((period) => ({
      label: t(logPeriods[period].label),
      period,
    })),
  ];
  const counts =
    list.snapshot?.logs.status === "ready"
      ? logPeriodCounts(list.snapshot.logs.items, list.filters)
      : undefined;
  for (const choice of choices) {
    const parts = [];
    if (counts) {
      const count = counts(choice.period);
      parts.push(countText(count, "{0} log entry", "{0} log entries"));
    }
    if (choice.period === list.filters.period) parts.push(t("Current"));
    if (parts.length) choice.description = parts.join(" · ");
  }
  const choice = await window.showQuickPick(choices, {
    title: t("Show Logs From"),
    placeHolder: t("Choose a time range for matching log entries"),
  });
  if (!choice || expected !== list.generation) return;
  list.show({ ...list.filters, period: choice.period });
}

async function filterByIntegration(list: FilterList) {
  const expected = list.generation;
  const { repairs, logs } = list.snapshot ?? {};
  const other = { ...list.filters, integration: undefined };
  const options = integrationOptions(
    repairs?.status === "ready" ? visibleRepairs(repairs.items, other) : [],
    logs?.status === "ready" ? visibleLogs(logs.items, other) : [],
  )
    .map(({ domain, repairs, logs }) => ({
      label: domainName(domain),
      domain,
      description:
        domain === list.filters.integration
          ? domain + " · " + t("Current")
          : domain,
      detail: [
        repairs && countText(repairs, "{0} repair", "{0} repairs"),
        logs && countText(logs, "{0} log entry", "{0} log entries"),
      ]
        .filter(Boolean)
        .join(" · "),
    }))
    .sort((a, b) => compareText(a.label, b.label));
  const picked = await window.showQuickPick(
    [{ label: t("All integrations"), domain: undefined }, ...options],
    {
      title: t("Filter by Integration"),
      placeHolder: options.length
        ? t("Choose an integration in the current results")
        : t("No matching repairs or logs identify an integration"),
      matchOnDescription: true,
    },
  );
  if (!picked || expected !== list.generation) return;
  list.show({ ...list.filters, integration: picked.domain });
}

async function groupRepairs(list: FilterList) {
  const expected = list.generation;
  const modes: RepairGrouping[] = ["flat", "object", "severity"];
  const choice = await window.showQuickPick(
    modes.map((mode) => ({
      mode,
      label: t(groupingLabels[mode]),
      description: mode === list.grouping ? t("Current") : undefined,
    })),
    { title: t("Group Repairs") },
  );
  if (!choice || expected !== list.generation || choice.mode === list.grouping)
    return;
  list.show(list.filters, choice.mode);
}

type Choice = QuickPickItem & {
  action:
    | "warnings"
    | "ignored"
    | "time"
    | "text"
    | "clear"
    | "integration"
    | "group";
};
export async function chooseFilters(list: FilterList) {
  const expected = list.generation;
  const { filters } = list;
  const choices: Choice[] = [
    {
      label: t("Group repairs…"),
      description: t(groupingLabels[list.grouping]),
      action: "group",
    },
    {
      label: t("Filter by integration…"),
      description: filters.integration
        ? domainName(filters.integration)
        : undefined,
      action: "integration",
    },
    {
      label: filters.errorsOnly ? t("Show warnings") : t("Hide warnings"),
      description: t("Repairs and logs"),
      action: "warnings",
    },
    {
      label: filters.ignored
        ? t("Hide ignored repairs")
        : t("Show ignored repairs"),
      action: "ignored",
    },
    {
      label: filters.period
        ? t("Change log time range…")
        : t("Filter logs by time…"),
      description: filters.period
        ? t(logPeriods[filters.period].label)
        : undefined,
      action: "time",
    },
    {
      label: filters.text ? t("Change text filter…") : t("Filter by text…"),
      description: filters.text ? `“${filters.text}”` : undefined,
      action: "text",
    },
  ];
  if (filtered(filters))
    choices.push({ label: t("Clear filters"), action: "clear" });
  const choice = await window.showQuickPick(choices, {
    title: t("Filter Repairs and Logs"),
    placeHolder: filterSummary(filters) || t("Showing everything"),
  });
  if (!choice || expected !== list.generation) return;
  if (choice.action === "group") return groupRepairs(list);
  if (choice.action === "integration") return filterByIntegration(list);
  if (choice.action === "time") return filterByTime(list);
  if (choice.action === "clear") return list.show(noFilters);

  // Another command can have changed them while the list was open.
  const now = list.filters;
  if (choice.action === "warnings")
    return list.show({ ...now, errorsOnly: !now.errorsOnly });
  if (choice.action === "ignored")
    return list.show({ ...now, ignored: !now.ignored });

  const value = await window.showInputBox({
    title: t("Filter Repairs and Logs"),
    prompt: t("Show only repairs and log entries containing this text."),
    placeHolder: t("An integration, logger or part of a message"),
    value: now.text,
  });
  if (value === undefined || expected !== list.generation) return;
  list.show({ ...list.filters, text: value.trim().slice(0, 100) });
}
