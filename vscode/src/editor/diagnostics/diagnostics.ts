import {
  commands,
  env,
  EventEmitter,
  type ExtensionContext,
  TreeItem,
  Uri,
  window,
  workspace,
} from "vscode";

import type { Away } from "../../connection/away.ts";
import { browserHome } from "../../connection/browser.ts";
import { homeName, onHomeNames } from "../../connection/home-name.ts";
import { openTab } from "../../connection/integrated-browser.ts";
import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import { referral } from "../../referral.ts";
import { sidebarVoice, tellAway } from "../away-notice.ts";
import { explain } from "./chat.ts";
import { detailPanel, type OpenDocument } from "./detail-panel.ts";
import { loadDiagnostics, loadLogs, loadRepairs } from "./diagnostics-data.ts";
import {
  filtered,
  type Filters,
  filterSummary,
  logDetails,
  logPeriods,
  noFilters,
  repairDetails,
  type Snapshot,
} from "./diagnostics-model.ts";
import {
  diagnosticNodes,
  groupItem,
  type Kind,
  type Node,
  quietItem,
  type RepairGrouping,
  rowIntegration,
  rowItem,
} from "./diagnostics-tree.ts";
import { chooseFilters } from "./filters.ts";
import type { YamlLocation } from "./locations.ts";
import { headline } from "./redaction.ts";

const watchedEvents = ["repairs_issue_registry_updated", "system_log_event"];
// A burst of log events becomes one refresh.
const refreshDelay = 2000;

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
  openDocument?: OpenDocument,
  welcomeVisible?: (visible: boolean) => void,
) {
  const change = new EventEmitter<Node | undefined>();
  const parents = new Map<Node, Node | undefined>();
  let grouping: RepairGrouping = "flat";
  // While the home is away, this is still the connection that filled the rows.
  let current: Remote | undefined;
  let away: Away | undefined;
  let generation = 0;
  let revision = 0;
  let snapshot: Snapshot | undefined;
  const dirty = new Set<keyof Snapshot>();
  let refreshing = false;
  let roots: Node[] = [];
  let filters: Filters = noFilters;
  let loading = false;
  let revealLogs = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let expiry: ReturnType<typeof setTimeout> | undefined;
  let stopWatching: (() => void) | undefined;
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

  // VS Code shows a new list a moment after it is made. What somebody selects
  // until then is still about the same repair or log. Not for a line in a file:
  // that can be another one by now.
  function latest(node: Node | undefined) {
    if (!node) return;
    const { id, generation: made } = node;
    for (const now of parents.keys())
      if (now.id === id && now.generation === made && valid(now)) return now;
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
        if (!valid(element)) return new TreeItem(t("Disconnected"));
        if (element.quiet) return quietItem(element);
        return element.row ? rowItem(element) : groupItem(element, filters);
      },
    },
  });

  const voice = sidebarVoice(view, 4, () => roots.length > 0);

  function render() {
    const parts: string[] = [];
    if (loading) parts.push(t("Loading repairs and logs…"));
    else if (
      snapshot?.repairs.status === "unavailable" &&
      snapshot.logs.status === "unavailable"
    )
      parts.push(t("Repairs and logs are unavailable. Refresh to try again."));
    else if (filtered(filters))
      parts.push(t("Filtered: {0}", filterSummary(filters)));
    voice.say(parts[0]);
    void commands.executeCommand(
      "setContext",
      "spook.diagnosticsFiltered",
      filtered(filters),
    );
  }

  function flushEvents() {
    timer = undefined;
    // Keep the current answer usable even if events outpace the server.
    if (!refreshing && dirty.size) void refresh(true);
  }

  async function refresh(eventsOnly = false) {
    clearTimeout(timer);
    timer = undefined;
    const remote = current;
    if (!remote || away || !view.visible) return;
    const pending = ++revision;
    if (!snapshot) {
      loading = true;
      render();
    }
    refreshing = true;
    const section = eventsOnly && dirty.size === 1 ? [...dirty][0] : undefined;
    dirty.clear();
    const result =
      snapshot && section
        ? section === "logs"
          ? { ...snapshot, logs: await loadLogs(remote.client) }
          : {
              ...snapshot,
              repairs: await loadRepairs(remote.client, env.language),
            }
        : await loadDiagnostics(remote.client, env.language);
    // A newer refresh, a hidden view or another home owns the tree now.
    if (pending !== revision || remote !== current) return;
    refreshing = false;
    loading = false;
    snapshot = result;
    rebuild();
    render();
    change.fire(undefined);
    if (!timer && dirty.size) flushEvents();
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
          if (!active || remote !== current || !view.visible) return;
          dirty.add(event_type === "system_log_event" ? "logs" : "repairs");
          timer ??= setTimeout(flushEvents, refreshDelay);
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
    refreshing = false;
    dirty.clear();
    clearRepairHint();
    revealLogs = false;
    clearTimeout(expiry);
    stopWatching?.();
    stopWatching = undefined;
    clearTimeout(timer);
    timer = undefined;
  }

  function sync() {
    if (current && !away && view.visible) {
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

  function update(remote?: Remote, lost?: Away) {
    if (lost && current?.home === lost.home) {
      away = lost;
      stop();
      revision++;
      loading = false;
      render();
      detail.homeLost();
      return;
    }

    away = undefined;
    if (remote && remote.home === current?.home) current = remote;
    if (remote !== current) {
      stop();
      revision++;
      generation++;
      current = remote;
      detail.close();
      filters = noFilters;
      grouping = "flat";
      parents.clear();
      snapshot = undefined;
      loading = false;
      roots = [];
      describe();
      render();
      change.fire(undefined);
    }
    sync();
  }

  function describe() {
    view.description = current && homeName(current);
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

  async function openYaml(source?: Node) {
    if (!current || !openLocation || !workspace.isTrusted || !valid(source))
      return;
    const remote = current;
    const locations = source.locations;
    if (!locations?.length) return;
    const live = () =>
      workspace.isTrusted && current === remote && valid(source);
    const location =
      locations.length === 1
        ? locations[0]
        : (
            await window.showQuickPick(
              locations.map((location) => ({
                label: location.path,
                description: t("Line {0}", location.line),
                location,
              })),
              { title: t("Open Reported YAML"), matchOnDescription: true },
            )
          )?.location;
    if (location && live()) await openLocation(location, live);
  }

  async function copy(selected?: Node) {
    const element = latest(selected);
    if (!element) return;
    const text = details(element);
    if (text === undefined) return;
    return copyText(text);
  }

  async function copyText(text: string) {
    await env.clipboard.writeText(text);
    window.setStatusBarMessage("$(check) " + t("Copied to clipboard"), 2500);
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
    if (away) return void tellAway(away);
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
        t("Could not open Home Assistant in your browser."),
      );
    } catch {
      if (remote === current)
        void window.showWarningMessage(
          t("Check the Home Assistant browser address."),
        );
    }
  }

  async function openInHome(selected?: Node) {
    const element = latest(selected);
    if (selected && !element) return;
    if (away) return tellAway(away);
    const request = clearRepairHint();
    const remote = current;
    if (!remote) return;
    const kind = element?.kind ?? "repairs";
    const active = () => remote === current && request === hintRequest;
    const opened =
      (await openTab(remote, active, kind)) ||
      (active() && (await openHomePage(homePages[kind])));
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
        ? t("In Repairs, show ignored issues and select “{0}”", name)
        : t("In Repairs, select “{0}”", name),
      15000,
    );
  }

  async function openIntegration(selected?: Node) {
    const element = latest(selected);
    const path = element?.row && rowIntegration(element.row);
    if (path) await openHomePage(path);
  }

  async function openLink(selected?: Node) {
    const element = latest(selected);
    const link =
      element?.row?.type === "repair" ? element.row.item.link : undefined;
    if (link)
      await openExternal(referral(link), t("Could not open this link."));
  }

  async function refreshCommand() {
    if (away) return commands.executeCommand("spook.tryAgain");
    if (!current) {
      void window.showInformationMessage(
        t("Connect to Home Assistant to see its repairs and logs."),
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

  const detail = detailPanel({
    get remote() {
      return current;
    },
    get away() {
      return away;
    },
    find,
    refresh,
    openInHome,
    openLink,
    openYaml: openLocation && openYaml,
    openDocument,
  });

  const filterList = {
    get filters() {
      return filters;
    },
    get grouping() {
      return grouping;
    },
    get snapshot() {
      return snapshot;
    },
    get generation() {
      return generation;
    },
    show(next: Filters, grouped = grouping) {
      grouping = grouped;
      apply(next);
    },
  };

  context.subscriptions.push(
    view,
    voice,
    onHomeNames(describe),
    change,
    view.onDidChangeVisibility(() => {
      welcomeVisible?.(view.visible);
      sync();
    }),
    commands.registerCommand("spook.refreshDiagnostics", refreshCommand),
    commands.registerCommand("spook.filterDiagnostics", () =>
      chooseFilters(filterList),
    ),
    commands.registerCommand(
      "spook.showDiagnostic",
      (expected: number, _: Kind, id: string) => detail.show(expected, id),
    ),
    commands.registerCommand("spook.openReportedYaml", openYaml),
    commands.registerCommand("spook.askAboutDiagnostic", (selected?: Node) => {
      const row = latest(selected)?.row;
      return row && explain(row);
    }),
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
        detail.close();
      },
    },
  );
  welcomeVisible?.(view.visible);
  return { update, showLogs };
}
