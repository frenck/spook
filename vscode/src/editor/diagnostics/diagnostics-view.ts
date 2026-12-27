import {
  commands,
  type Disposable,
  EventEmitter,
  TreeItem,
  type TreeView,
  window,
} from "vscode";

import type { Away } from "../../connection/away.ts";
import { homeName, onHomeNames } from "../../connection/home-name.ts";
import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import { can } from "../../protocol/capabilities.ts";
import { messageOf } from "../../protocol/values.ts";
import { sidebarVoice } from "../away-notice.ts";
import { type HomeLog, listLogs } from "../logs/home-logs.ts";
import { allLogsNode, homeLogNodes, noListNode } from "../logs/log-rows.ts";
import { DiagnosticsFeed } from "./diagnostics-feed.ts";
import {
  filtered,
  type Filters,
  filterSummary,
  type LogEntry,
  logPeriods,
  noFilters,
} from "./diagnostics-model.ts";
import {
  diagnosticNodes,
  entryNode,
  groupItem,
  type Node,
  quietItem,
  type RepairGrouping,
  rowItem,
} from "./diagnostics-tree.ts";

// The longest that a timer can wait.
const longestTimer = 2_147_483_647;

// What opened from the view, and goes with the home it is about.
type Followers = {
  onStop(): void;
  onHomeLost(): void;
  onHomeChange(): void;
  onVisible(visible: boolean): void;
};

// The view with the repairs and the logs of the connected home.
export class DiagnosticsView implements Disposable {
  // While the home is away, this is still the connection that filled the rows.
  remote: Remote | undefined;
  away: Away | undefined;
  // Another number means another home. A row of an older one does nothing.
  generation = 0;
  filters: Filters = noFilters;
  grouping: RepairGrouping = "flat";

  private readonly followers: Followers;
  private readonly feed = new DiagnosticsFeed(this);
  private readonly change = new EventEmitter<Node | undefined>();
  private readonly tree: TreeView<Node>;
  private readonly voice: ReturnType<typeof sidebarVoice>;
  private readonly subscriptions: Disposable[];
  private roots: Node[] = [];
  private readonly parents = new Map<Node, Node | undefined>();
  // The entry the person went to from a line in a log. It can be out of the
  // list, so it stays for as long as the home does.
  private entryOfLog: Node | undefined;
  private expiry: ReturnType<typeof setTimeout> | undefined;
  private revealLogs = false;
  // Which logs there are, from the first time the person opens that group.
  private homeLogs: Promise<HomeLog[]> | undefined;

  constructor(followers: Followers) {
    this.followers = followers;
    this.tree = window.createTreeView<Node>("spook.diagnostics", {
      treeDataProvider: {
        onDidChangeTreeData: this.change.event,
        getChildren: (node) => {
          if (!node) return this.roots;
          if (!this.valid(node)) return [];
          return (
            node.rows ?? (node.id === "allLogs" ? this.readHomeLogs(node) : [])
          );
        },
        getParent: (node) =>
          this.valid(node) ? this.parents.get(node) : undefined,
        getTreeItem: (node) => this.itemOf(node),
      },
    });
    this.voice = sidebarVoice(this.tree, 4, () => this.roots.length > 0);
    this.subscriptions = [
      this.tree,
      this.voice,
      onHomeNames(() => this.describe()),
      this.change,
      this.tree.onDidChangeVisibility(() => {
        followers.onVisible(this.visible);
        this.sync();
      }),
    ];
  }

  get visible() {
    return this.tree.visible;
  }

  get snapshot() {
    return this.feed.snapshot;
  }

  update(remote?: Remote, lost?: Away) {
    if (lost && this.remote?.home === lost.home) {
      this.away = lost;
      this.stop();
      this.render();
      this.followers.onHomeLost();
      return;
    }

    this.away = undefined;
    // The same home, over a new connection.
    if (remote && remote.home === this.remote?.home) this.remote = remote;
    if (remote !== this.remote) this.changeHome(remote);
    this.sync();
  }

  show(filters: Filters, grouping = this.grouping) {
    this.filters = filters;
    this.grouping = grouping;
    this.redraw();
  }

  refresh() {
    this.homeLogs = undefined;
    return this.feed.refresh();
  }

  async showLogs(remote: Remote) {
    if (remote !== this.remote) return;
    this.revealLogs = true;
    const { revision } = this.feed;
    try {
      await commands.executeCommand("spook.diagnostics.focus");
      // A newly visible view already started its own refresh.
      if (
        remote === this.remote &&
        revision === this.feed.revision &&
        this.visible
      )
        await this.feed.refresh();
    } catch (error) {
      if (remote === this.remote) this.revealLogs = false;
      throw error;
    }
  }

  // Makes a row of an entry, without a place in the list.
  hold(entry: LogEntry) {
    if (this.entryOfLog) this.parents.delete(this.entryOfLog);
    this.entryOfLog = entryNode(entry, this.generation);
    this.index(this.entryOfLog);
    return this.entryOfLog;
  }

  valid(node: Node | undefined): node is Node {
    return (
      !!node &&
      this.parents.has(node) &&
      node.generation === this.generation &&
      Date.now() < this.expiresAt(node)
    );
  }

  find(generation: number, id: string) {
    if (generation !== this.generation) return;
    for (const node of this.parents.keys())
      if (node.row && node.id === id && this.valid(node)) return node;
  }

  // VS Code shows a new list a moment after it is made. A row that is selected
  // until then is still about the same repair or log. Not for a line in a file:
  // that can be another one by now.
  latest(node: Node | undefined) {
    if (!node) return;
    const { id, generation } = node;
    for (const now of this.parents.keys())
      if (now.id === id && now.generation === generation && this.valid(now))
        return now;
  }

  onLoading() {
    this.render();
  }

  async onSnapshot() {
    this.redraw();
    if (!this.revealLogs) return;
    this.revealLogs = false;
    const target = this.logToReveal();
    if (!target) return;
    try {
      await this.tree.reveal(target, { focus: true, select: true });
    } catch {
      // A filter change or hidden view can retire the row during reveal.
    }
  }

  dispose() {
    for (const subscription of this.subscriptions) subscription.dispose();
    this.stop();
    this.generation++;
    this.remote = undefined;
    this.feed.snapshot = undefined;
  }

  private changeHome(remote: Remote | undefined) {
    this.stop();
    this.generation++;
    this.remote = remote;
    this.entryOfLog = undefined;
    this.followers.onHomeChange();
    this.filters = noFilters;
    this.grouping = "flat";
    this.parents.clear();
    this.feed.snapshot = undefined;
    this.homeLogs = undefined;
    this.roots = [];
    this.describe();
    this.render();
    this.change.fire(undefined);
  }

  private sync() {
    if (!this.remote || this.away || !this.visible) {
      this.stop();
      return;
    }
    // The hidden view had no expiry timer. Recheck cached rows immediately
    // while the fresh request is in flight.
    if (!this.feed.listening && this.snapshot && this.filters.period)
      this.redraw();
    this.feed.start(this.remote);
  }

  private stop() {
    this.followers.onStop();
    this.revealLogs = false;
    clearTimeout(this.expiry);
    this.feed.stop();
  }

  private describe() {
    this.tree.description = this.remote && homeName(this.remote);
  }

  private redraw() {
    this.rebuild();
    this.render();
    this.change.fire(undefined);
  }

  private render() {
    this.voice.say(this.message());
  }

  private message() {
    const { loading, snapshot } = this.feed;
    if (loading) return t("Loading repairs and logs…");
    if (
      snapshot?.repairs.status === "unavailable" &&
      snapshot.logs.status === "unavailable"
    )
      return t("Repairs and logs are unavailable. Refresh to try again.");
    if (filtered(this.filters))
      return t("Filtered: {0}", filterSummary(this.filters));
  }

  // The home is only asked once. What else happens in this view makes the rows
  // again, and a refresh by the person asks again.
  private async readHomeLogs(group: Node): Promise<Node[]> {
    const { remote, generation } = this;
    if (!remote) return [];
    const asked = (this.homeLogs ??= listLogs(remote));
    try {
      const logs = await asked;
      if (!this.valid(group)) return [];
      group.rows = homeLogNodes(logs, generation);
      this.index(group, this.parents.get(group));
      return group.rows;
    } catch (error) {
      if (this.homeLogs === asked) this.homeLogs = undefined;
      if (!this.valid(group)) return [];
      const reason = messageOf(error, t("Could not list the logs."));
      const row = noListNode(reason, generation);
      this.index(row, group);
      return [row];
    }
  }

  private index(node: Node, parent?: Node) {
    this.parents.set(node, parent);
    for (const child of node.rows ?? []) this.index(child, node);
  }

  private rebuild() {
    clearTimeout(this.expiry);
    const now = Date.now();
    const { snapshot, filters, generation, grouping } = this;
    this.roots = snapshot
      ? diagnosticNodes(snapshot, { filters, grouping, generation, now })
      : [];
    if (
      snapshot &&
      this.remote &&
      can(this.remote, "editor.logs") &&
      !filtered(filters)
    )
      this.roots.push(allLogsNode(generation));
    this.parents.clear();
    for (const root of this.roots) this.index(root);
    if (this.entryOfLog) this.index(this.entryOfLog);
    if (filters.period && this.visible) this.redrawWhenExpired(now);
  }

  private redrawWhenExpired(now: number) {
    let next = Infinity;
    for (const row of this.logs()?.rows ?? [])
      next = Math.min(next, this.expiresAt(row));
    if (!Number.isFinite(next)) return;
    this.expiry = setTimeout(
      () => {
        if (this.remote && this.visible) this.redraw();
      },
      Math.min(next - now, longestTimer),
    );
  }

  // The range includes its exact lower bound. Retire a row on the first
  // millisecond outside the range, using the same clock for actions and UI.
  private expiresAt(node: Node) {
    const { period } = this.filters;
    if (!period || node.row?.type !== "log" || node === this.entryOfLog)
      return Infinity;
    const { last, first } = node.row.item;
    return (last ?? first ?? Infinity) + logPeriods[period].span + 1;
  }

  private logs() {
    return this.roots.find((root) => root.kind === "logs");
  }

  // Why the configuration check itself failed, when that is in the logs.
  private logToReveal() {
    const logs = this.logs();
    const check = logs?.rows?.find(
      ({ row }) =>
        row?.type === "log" &&
        row.item.messages.some((message) =>
          message.includes("The system cannot check_config"),
        ),
    );
    return check ?? logs?.rows?.[0] ?? logs;
  }

  private itemOf(node: Node) {
    if (!this.valid(node)) return new TreeItem(t("Disconnected"));
    if (node.quiet) return quietItem(node);
    if (node.item) return node.item;
    return node.row ? rowItem(node) : groupItem(node, this.filters);
  }
}
