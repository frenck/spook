import { referral } from "../../referral.ts";
import { domainName } from "../home/domain-names.ts";
import {
  commands,
  env,
  EventEmitter,
  TreeItem,
  Uri,
  window,
  workspace,
  type ExtensionContext,
  type QuickPickItem,
} from "vscode";
import { browserHome } from "../../connection/browser.ts";
import type { Remote } from "../../connection/session.ts";
import { headline } from "./redaction.ts";
import type { YamlLocation } from "./locations.ts";
import { loadDiagnostics } from "./diagnostics-data.ts";
import {
  filtered,
  filterSummary,
  integrationOptions,
  visibleLogs,
  visibleRepairs,
  logDetails,
  logPeriodCounts,
  logPeriods,
  noFilters,
  repairDetails,
  type Filters,
  type LogPeriod,
  type Snapshot,
} from "./diagnostics-model.ts";
import {
  diagnosticNodes,
  groupItem,
  rowIntegration,
  rowItem,
  type Node,
  type Kind,
  type RepairGrouping,
} from "./diagnostics-tree.ts";

const scheme = "spook-diagnostic";
const watchedEvents = ["repairs_issue_registry_updated", "system_log_event"];
// A burst of log events becomes one refresh.
const refreshDelay = 2000;
const documentLimit = 20;

const homePages: Record<Kind, string> = {
  repairs: "config/repairs",
  logs: "config/logs",
};
type OpenLocation = (
  location: YamlLocation,
  current: () => boolean,
) => Promise<void>;
export function registerDiagnostics(
  context: ExtensionContext,
  openLocation?: OpenLocation,
) {
  const change = new EventEmitter<Node | undefined>();
  const documents = new Map<
    string,
    { text: string; locations?: YamlLocation[] }
  >();
  const parents = new Map<Node, Node | undefined>();
  let grouping: RepairGrouping = "flat";
  let current: Remote | undefined;
  let generation = 0;
  let revision = 0;
  let snapshot: Snapshot | undefined;
  let roots: Node[] = [];
  let filters: Filters = noFilters;
  let loading = false;
  let revealLogs = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let expiry: ReturnType<typeof setTimeout> | undefined;
  let stopWatching: (() => void) | undefined;
  let sequence = 0;
  let hintRequest = 0;
  let repairHint: { dispose(): void } | undefined;

  // The range includes its exact lower bound. Retire a row on the first
  // millisecond outside the range, using the same clock for actions and UI.
  function expiresAt(node: Node) {
    if (!filters.period || node.row?.type !== "log") return Infinity;
    const { last, first } = node.row.item;
    return (last ?? first ?? Infinity) + logPeriods[filters.period].span + 1;
  }

  function rebuild() {
    clearTimeout(expiry);
    const now = Date.now();
    roots = snapshot
      ? diagnosticNodes(snapshot, filters, generation, now, grouping)
      : [];
    parents.clear();
    function index(node: Node, parent?: Node) {
      parents.set(node, parent);
      for (const child of node.rows ?? []) index(child, node);
    }
    for (const root of roots) index(root);
    if (!filters.period || !view.visible) return;
    let next = Infinity;
    for (const row of roots.find((root) => root.kind === "logs")?.rows ?? [])
      next = Math.min(next, expiresAt(row));
    if (Number.isFinite(next))
      expiry = setTimeout(
        () => {
          if (current && view.visible) apply(filters);
        },
        Math.min(next - now, 2_147_483_647),
      );
  }

  function valid(value: Node | undefined): value is Node {
    return (
      !!value &&
      parents.has(value) &&
      value.generation === generation &&
      Date.now() < expiresAt(value)
    );
  }

  const view = window.createTreeView<Node>("spook.diagnostics", {
    treeDataProvider: {
      onDidChangeTreeData: change.event,
      getChildren(element) {
        if (!element) return roots;
        return valid(element) ? (element.rows ?? []) : [];
      },
      getParent(element) {
        return valid(element) ? parents.get(element) : undefined;
      },
      getTreeItem(element) {
        if (!valid(element)) return new TreeItem("Disconnected");
        return element.row ? rowItem(element) : groupItem(element, filters);
      },
    },
  });

  function render() {
    const parts: string[] = [];
    if (loading) parts.push("Loading repairs and logs…");
    else if (
      snapshot?.repairs.status === "unavailable" &&
      snapshot.logs.status === "unavailable"
    )
      parts.push("Repairs and logs are unavailable. Refresh to try again.");
    else if (filtered(filters))
      parts.push("Filtered: " + filterSummary(filters));
    view.message = parts[0];
    void commands.executeCommand(
      "setContext",
      "spook.diagnosticsFiltered",
      filtered(filters),
    );
  }

  async function refresh() {
    clearTimeout(timer);
    timer = undefined;
    const remote = current;
    if (!remote || !view.visible) return;
    const pending = ++revision;
    if (!snapshot) {
      loading = true;
      render();
    }
    const result = await loadDiagnostics(remote.client, env.language);
    // A newer refresh, a hidden view or another home owns the tree now.
    if (pending !== revision || remote !== current) return;
    loading = false;
    snapshot = result;
    rebuild();
    render();
    change.fire(undefined);
    if (revealLogs) {
      revealLogs = false;
      const group = roots.find((root) => root.kind === "logs");
      const check = group?.rows?.find(
        ({ row }) =>
          row?.type === "log" &&
          row.item.messages.some((message) =>
            message.includes("The system cannot check_config"),
          ),
      );
      const target = check ?? group?.rows?.[0] ?? group;
      if (target) {
        try {
          await view.reveal(target, { focus: true, select: true });
        } catch {
          // A filter change or hidden view can retire the row during reveal.
        }
      }
    }
  }

  async function showLogs(remote: Remote) {
    if (remote !== current) return;
    revealLogs = true;
    const before = revision;
    try {
      await commands.executeCommand("spook.diagnostics.focus");
      // A newly visible view already started its own refresh.
      if (remote === current && before === revision && view.visible)
        await refresh();
    } catch (error) {
      if (remote === current) revealLogs = false;
      throw error;
    }
  }

  function watch(remote: Remote) {
    let active = true;
    const subscriptions = watchedEvents.map((event_type) =>
      remote.client
        .subscribe("subscribe_events", { event_type }, () => {
          if (!active || remote !== current || !view.visible || timer) return;
          timer = setTimeout(() => void refresh(), refreshDelay);
        })
        .catch(() => undefined),
    );
    return () => {
      active = false;
      for (const subscription of subscriptions)
        void subscription.then((stop) => stop?.());
    };
  }

  function clearRepairHint() {
    repairHint?.dispose();
    repairHint = undefined;
    return ++hintRequest;
  }

  function stop() {
    clearRepairHint();
    revealLogs = false;
    clearTimeout(expiry);
    stopWatching?.();
    stopWatching = undefined;
    clearTimeout(timer);
    timer = undefined;
  }

  function sync() {
    if (current && view.visible) {
      // The hidden view had no expiry timer. Recheck cached rows immediately
      // while the fresh request is in flight.
      if (!stopWatching && snapshot && filters.period) apply(filters);
      stopWatching ??= watch(current);
      void refresh();
      return;
    }
    // Nothing on screen: stop listening and drop whatever is in flight.
    stop();
    revision++;
    loading = false;
  }

  function update(remote?: Remote) {
    if (remote !== current) {
      stop();
      revision++;
      generation++;
      current = remote;
      documents.clear();
      filters = noFilters;
      grouping = "flat";
      parents.clear();
      snapshot = undefined;
      loading = false;
      roots = [];
      view.description = remote?.name;
      render();
      change.fire(undefined);
    }
    sync();
  }

  function find(expected: number, id: string) {
    if (expected !== generation) return;
    for (const leaf of parents.keys())
      if (leaf.row && leaf.id === id && valid(leaf)) return leaf;
  }

  function details(leaf: Node) {
    return leaf.row?.type === "repair"
      ? repairDetails(leaf.row.item)
      : leaf.row
        ? logDetails(leaf.row.item)
        : undefined;
  }

  async function show(expected: number, _: Kind, id: string) {
    const leaf = find(expected, id);
    const text = leaf && details(leaf);
    if (!leaf?.row || text === undefined) {
      void window.showInformationMessage(
        "This item is no longer in the list. Refresh Diagnostics to see what is current.",
      );
      return;
    }
    // VS Code retains document URIs in history. Do not put messages or
    // repair titles in them, even after redaction.
    const uri = Uri.from({
      scheme,
      authority: String(++sequence),
      path:
        (leaf.locations ? "/linked" : "") +
        (leaf.row.type === "repair"
          ? "/repairs/repair.txt"
          : "/logs/entry.log"),
    });
    documents.set(uri.toString(), { text, locations: leaf.locations });
    // Documents are snapshots; only the latest few are worth keeping.
    while (documents.size > documentLimit)
      documents.delete(documents.keys().next().value!);
    const doc = await workspace.openTextDocument(uri);
    if (valid(leaf)) await window.showTextDocument(doc, { preview: true });
    else documents.delete(uri.toString());
  }

  async function openYaml(target?: Node | Uri) {
    if (!current || !openLocation) return;
    const remote = current;
    const source =
      target && "generation" in target && valid(target) ? target : undefined;
    const uri =
      target && "scheme" in target
        ? target
        : !target
          ? window.activeTextEditor?.document.uri
          : undefined;
    const key = uri?.scheme === scheme ? uri.toString() : undefined;
    const snapshot = key ? documents.get(key) : undefined;
    const locations = source?.locations ?? snapshot?.locations;
    if (!locations?.length) return;
    const live = () =>
      current === remote &&
      (source ? valid(source) : !!key && documents.get(key) === snapshot);
    const location =
      locations.length === 1
        ? locations[0]
        : (
            await window.showQuickPick(
              locations.map((location) => ({
                label: location.path,
                description: "Line " + location.line,
                location,
              })),
              { title: "Open Reported YAML", matchOnDescription: true },
            )
          )?.location;
    if (location && live()) await openLocation(location, live);
  }

  async function copy(element?: Node) {
    if (!valid(element)) return;
    const text = details(element);
    if (text === undefined) return;
    await env.clipboard.writeText(text);
    window.setStatusBarMessage("$(check) Copied to clipboard", 2500);
  }

  async function openExternal(href: string, failure: string) {
    const opened = await env.openExternal(Uri.parse(href));
    if (!opened) void window.showWarningMessage(failure);
    return opened;
  }

  // Every page opens on the address the user trusts for this home, and only
  // while that home is still the one on screen.
  async function openHomePage(path: string) {
    const remote = current;
    if (!remote) return;
    const expected = generation;
    try {
      const base = await browserHome(remote.home);
      if (
        !base ||
        expected !== generation ||
        new URL(base).hostname.endsWith(".invalid")
      )
        return;
      return await openExternal(
        new URL(path, base).href,
        "Could not open Home Assistant in your browser.",
      );
    } catch {
      if (remote === current)
        void window.showWarningMessage(
          "Check the Home Assistant browser address.",
        );
    }
  }

  async function openInHome(element?: Node) {
    if (element && !valid(element)) return;
    const request = clearRepairHint();
    const opened = await openHomePage(homePages[element?.kind ?? "repairs"]);
    if (
      !opened ||
      request !== hintRequest ||
      !valid(element) ||
      element.row?.type !== "repair"
    )
      return;
    // Home Assistant opens the issue dialog from the list, without an
    // issue-specific route. Keep its title local and out of browser history.
    const { title, ignored } = element.row.item;
    const name = headline(title, 100).replaceAll("$(", "$ (");
    repairHint = window.setStatusBarMessage(
      ignored
        ? `In Repairs, show ignored issues and select “${name}”`
        : `In Repairs, select “${name}”`,
      15000,
    );
  }

  async function openIntegration(element?: Node) {
    const path = valid(element) && element.row && rowIntegration(element.row);
    if (path) await openHomePage(path);
  }

  async function openLink(element?: Node) {
    const link =
      valid(element) && element.row?.type === "repair"
        ? element.row.item.link
        : undefined;
    if (link) await openExternal(referral(link), "Could not open this link.");
  }

  async function refreshCommand() {
    if (!current) {
      void window.showInformationMessage(
        "Connect to Home Assistant to see its repairs and logs.",
      );
      return;
    }
    if (view.visible) return refresh();
    // Showing the view refreshes it through the visibility handler.
    await commands.executeCommand("spook.diagnostics.focus");
  }

  function apply(next: Filters) {
    filters = next;
    rebuild();
    render();
    change.fire(undefined);
  }

  type PeriodChoice = QuickPickItem & { period?: LogPeriod };
  async function filterByTime() {
    const expected = generation;
    const choices: PeriodChoice[] = [
      { label: "Any time" },
      ...(Object.keys(logPeriods) as LogPeriod[]).map((period) => ({
        label: logPeriods[period].label,
        period,
      })),
    ];
    const counts =
      snapshot?.logs.status === "ready"
        ? logPeriodCounts(snapshot.logs.items, filters)
        : undefined;
    for (const choice of choices) {
      const parts = [];
      if (counts) {
        const count = counts(choice.period);
        parts.push(count === 1 ? "1 log entry" : count + " log entries");
      }
      if (choice.period === filters.period) parts.push("Current");
      if (parts.length) choice.description = parts.join(" · ");
    }
    const choice = await window.showQuickPick(choices, {
      title: "Show Logs From",
      placeHolder: "Choose a time range for matching log entries",
    });
    if (!choice || expected !== generation) return;
    apply({ ...filters, period: choice.period });
  }

  async function filterByIntegration() {
    const expected = generation;
    const { repairs, logs } = snapshot ?? {};
    const other = { ...filters, integration: undefined };
    const options = integrationOptions(
      repairs?.status === "ready" ? visibleRepairs(repairs.items, other) : [],
      logs?.status === "ready" ? visibleLogs(logs.items, other) : [],
    )
      .map(({ domain, repairs, logs }) => ({
        label: domainName(domain),
        domain,
        description:
          domain === filters.integration ? domain + " · Current" : domain,
        detail: [
          repairs && (repairs === 1 ? "1 repair" : repairs + " repairs"),
          logs && (logs === 1 ? "1 log entry" : logs + " log entries"),
        ]
          .filter(Boolean)
          .join(" · "),
      }))
      .sort((a, b) => a.label.localeCompare(b.label));
    const picked = await window.showQuickPick(
      [{ label: "All integrations", domain: undefined }, ...options],
      {
        title: "Filter by Integration",
        placeHolder: options.length
          ? "Choose an integration in the current results"
          : "No matching repairs or logs identify an integration",
        matchOnDescription: true,
      },
    );
    if (!picked || expected !== generation) return;
    apply({ ...filters, integration: picked.domain });
  }

  const groupingLabels: Record<RepairGrouping, string> = {
    flat: "No grouping",
    object: "By object",
    severity: "By severity",
  };

  async function groupRepairs() {
    const expected = generation;
    const modes: RepairGrouping[] = ["flat", "object", "severity"];
    const choice = await window.showQuickPick(
      modes.map((mode) => ({
        mode,
        label: groupingLabels[mode],
        description: mode === grouping ? "Current" : undefined,
      })),
      { title: "Group Repairs" },
    );
    if (!choice || expected !== generation || choice.mode === grouping) return;
    grouping = choice.mode;
    apply(filters);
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
  async function filter() {
    const expected = generation;
    const choices: Choice[] = [
      {
        label: "Group repairs…",
        description: groupingLabels[grouping],
        action: "group",
      },
      {
        label: "Filter by integration…",
        description: filters.integration
          ? domainName(filters.integration)
          : undefined,
        action: "integration",
      },
      {
        label: filters.errorsOnly ? "Show warnings" : "Hide warnings",
        description: "Repairs and logs",
        action: "warnings",
      },
      {
        label: filters.ignored
          ? "Hide ignored repairs"
          : "Show ignored repairs",
        action: "ignored",
      },
      {
        label: filters.period
          ? "Change log time range…"
          : "Filter logs by time…",
        description: filters.period
          ? logPeriods[filters.period].label
          : undefined,
        action: "time",
      },
      {
        label: filters.text ? "Change text filter…" : "Filter by text…",
        description: filters.text ? `“${filters.text}”` : undefined,
        action: "text",
      },
    ];
    if (filtered(filters))
      choices.push({ label: "Clear filters", action: "clear" });
    const choice = await window.showQuickPick(choices, {
      title: "Filter Repairs and Logs",
      placeHolder: filterSummary(filters) || "Showing everything",
    });
    if (!choice || expected !== generation) return;
    if (choice.action === "group") return groupRepairs();
    if (choice.action === "integration") return filterByIntegration();
    if (choice.action === "time") return filterByTime();
    if (choice.action === "warnings")
      filters = { ...filters, errorsOnly: !filters.errorsOnly };
    else if (choice.action === "ignored")
      filters = { ...filters, ignored: !filters.ignored };
    else if (choice.action === "clear") filters = noFilters;
    else {
      const value = await window.showInputBox({
        title: "Filter Repairs and Logs",
        prompt: "Show only repairs and log entries containing this text.",
        placeHolder: "An integration, logger or part of a message",
        value: filters.text,
      });
      if (value === undefined || expected !== generation) return;
      filters = { ...filters, text: value.trim().slice(0, 100) };
    }
    apply(filters);
  }

  context.subscriptions.push(
    view,
    change,
    view.onDidChangeVisibility(sync),
    workspace.registerTextDocumentContentProvider(scheme, {
      provideTextDocumentContent(uri) {
        return (
          documents.get(uri.toString())?.text ??
          "This diagnostic is no longer available. Refresh Diagnostics and open it again.\n"
        );
      },
    }),
    workspace.onDidCloseTextDocument((doc) => {
      if (doc.uri.scheme === scheme) documents.delete(doc.uri.toString());
    }),
    commands.registerCommand("spook.refreshDiagnostics", refreshCommand),
    commands.registerCommand("spook.filterDiagnostics", filter),
    commands.registerCommand("spook.filterDiagnosticsByTime", filterByTime),
    commands.registerCommand("spook.showDiagnostic", show),
    commands.registerCommand("spook.openReportedYaml", openYaml),
    commands.registerCommand("spook.copyDiagnostic", copy),
    commands.registerCommand("spook.openDiagnosticsInHome", openInHome),
    commands.registerCommand("spook.openRepairLink", openLink),
    commands.registerCommand(
      "spook.openDiagnosticIntegration",
      openIntegration,
    ),
    {
      dispose() {
        stop();
        revision++;
        generation++;
        current = undefined;
        snapshot = undefined;
        documents.clear();
      },
    },
  );
  return { update, showLogs };
}
