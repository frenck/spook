import { countText, locale, t } from "../../i18n.ts";
import {
  commands,
  EventEmitter,
  ThemeIcon,
  TreeItem,
  TreeItemCollapsibleState,
  window,
  type ExtensionContext,
} from "vscode";
import { wasState, type Away } from "../../connection/away.ts";
import { accessible } from "../accessibility.ts";
import { sidebarVoice, tellAway } from "../away-notice.ts";
import { takingItsTime } from "../taking-its-time.ts";
import { mapping } from "../../protocol/values.ts";
import type { Remote } from "../../connection/session.ts";
import type { DocumentRef } from "../drafts/draft.ts";
import type { HomeData } from "../home/home-data.ts";
import { activityWord } from "../workspace/activity.ts";
import { categoryCommand } from "../workspace/document-categories.ts";
import type { ExplorerFile } from "../workspace/explorer-model.ts";
import { documentIcons } from "../workspace/icons/document-icons.ts";
import type { RunMatch } from "./run-matches.ts";
import {
  automationRoots,
  recentRuns,
  runFilters,
  runOutcome,
  type RunFilter,
  type RunNode,
} from "./run-tree.ts";
import { runDuration, runTimestamp } from "./trace-data.ts";

const runIcons = new Map([
  ["Errors", "error"],
  ["Finished", "pass"],
  ["Running", "play-circle"],
  ["Conditions not met", "circle-outline"],
  ["Skipped", "debug-step-over"],
  ["Cancelled", "circle-slash"],
  ["Aborted", "debug-stop"],
  ["Unknown outcome", "question"],
]);

async function treeItem(
  node: RunNode,
  resolveIcon: ReturnType<typeof documentIcons>,
  away: Away | undefined,
) {
  if ("message" in node) return new TreeItem(node.message);
  if ("match" in node) {
    const { run } = node.match;
    // Every other outcome is recorded, so it stays true.
    const running = run.outcome === "Running";
    const outcome = wasState(t(run.outcome), running && !!away);
    const item = new TreeItem(outcome);
    item.contextValue = "spook.recordedRun";
    const duration = runDuration(run);
    const timestamp = runTimestamp(run);
    item.description = [timestamp, duration, run.trigger]
      .filter(Boolean)
      .join(" · ");
    const details = [
      node.file.label,
      node.file.label !== node.file.ref.id && node.file.ref.id,
      outcome,
      timestamp,
      duration ?? (running ? undefined : t("Duration unavailable")),
      run.trigger ?? t("Trigger unavailable"),
    ].filter(Boolean);
    item.tooltip = details.join("\n");
    item.accessibilityInformation = accessible(...details);
    item.iconPath = new ThemeIcon(runIcons.get(runOutcome(run)) ?? "history");
    item.command = {
      command: "spook.openRecordedRun",
      title: t("Open Recorded Run"),
      arguments: [node],
    };
    return item;
  }
  const item = new TreeItem(node.label, TreeItemCollapsibleState.Collapsed);
  if ("children" in node) {
    item.id = "category/" + node.id;
    item.iconPath = ThemeIcon.Folder;
    item.description = node.children.length.toLocaleString(locale);
    item.accessibilityInformation = accessible(
      node.label,
      countText(node.children.length, "{0} automation", "{0} automations"),
    );
  } else {
    item.id = node.ref.id;
    item.contextValue = "spook.runAutomation";
    // This list does not follow what runs right now, so it does not say so.
    const word = activityWord("automation", { state: node.activity?.state });
    const status = word && wasState(word, !!away);
    item.description = status;
    item.tooltip = node.ref.id;
    item.accessibilityInformation = accessible(
      node.label,
      status,
      node.label !== node.ref.id && node.ref.id,
    );
    item.iconPath = await resolveIcon(node.icon, node.fallback);
  }
  return item;
}

type Branch = {
  file: ExplorerFile;
  expanded: boolean;
  hidden: boolean;
  dirty: boolean;
  rows: RunNode[];
  loading?: Promise<RunNode[]>;
};

function categoryChanged(type: string, data: Record<string, unknown>) {
  if (type === "category_registry_updated") return data.scope === "automation";
  return (
    typeof data.entity_id === "string" &&
    data.entity_id.startsWith("automation.") &&
    mapping(data.changes) &&
    Object.hasOwn(data.changes, "categories")
  );
}

export function registerAutomationRuns(
  context: ExtensionContext,
  current: () => Remote | undefined,
  edit: (remote: Remote, ref: DocumentRef) => Promise<unknown>,
  open: (remote: Remote, match: RunMatch) => Promise<void>,
) {
  const change = new EventEmitter<RunNode[] | undefined>();
  let remote: Remote | undefined;
  let away: Away | undefined;
  let filter: RunFilter = "All runs";
  let resolveIcon = documentIcons(undefined);
  let roots: RunNode[] = [];
  let active = new WeakSet<RunNode>();
  let stopWatching: (() => void) | undefined;
  // Automations in YAML files run too, but have no row here. Look for an
  // unknown one once, not on every run.
  const absent = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const branches = new Map<string, Branch>();
  const pending = new Set<Branch>();
  const polling = new Set<Branch>();
  let pollTimer: ReturnType<typeof setTimeout> | undefined;

  function available(node: RunNode) {
    return view.visible && (!!away || remote === current()) && active.has(node);
  }

  const view = window.createTreeView<RunNode>("spook.automationRuns", {
    treeDataProvider: {
      onDidChangeTreeData: change.event,
      getTreeItem: (node) => treeItem(node, resolveIcon, away),
      async getChildren(node): Promise<RunNode[]> {
        if (!node) return roots;
        if (!available(node)) return [];
        if ("children" in node) return node.children;
        if (!("ref" in node)) return [];
        const branch = branches.get(node.ref.id);
        if (!branch || branch.hidden) return [];
        branch.expanded = true;
        if (away)
          return branch.rows.length
            ? branch.rows
            : [{ message: t("Not loaded before the connection was lost.") }];
        branch.loading ??= history(branch);
        return branch.loading;
      },
    },
  });

  const voice = sidebarVoice(view, 3, () => roots.length > 0);

  async function history(branch: Branch) {
    if (polling.delete(branch)) armPoll();
    branch.dirty = false;
    const rows = await recentRuns(branch.file, filter);
    // The answer got lost with the connection. What was here is still right.
    if (away) return branch.rows;
    if (!available(branch.file)) return [];
    branch.loading = undefined;
    if (!branch.expanded || branch.hidden) {
      branch.dirty = true;
      return [];
    }
    for (const child of branch.rows) active.delete(child);
    for (const child of rows) active.add(child);
    branch.rows = rows;
    track(branch);
    schedule(branch);
    return rows;
  }

  // Failed conditions never emit automation_triggered and a running trace
  // can finish long after that event. Rotate a few visible histories at a
  // time. A branch rejoins the queue only after VS Code reads it again.
  function track(branch: Branch) {
    if (
      !away &&
      branch.file.traceKey &&
      branch.expanded &&
      !branch.hidden &&
      !branch.loading &&
      branch.rows.length
    )
      polling.add(branch);
    else polling.delete(branch);
    armPoll();
  }

  function armPoll() {
    if (!polling.size) {
      clearTimeout(pollTimer);
      pollTimer = undefined;
      return;
    }
    pollTimer ??= setTimeout(() => {
      pollTimer = undefined;
      let remaining = 5;
      for (const branch of polling) {
        polling.delete(branch);
        if (
          !available(branch.file) ||
          branch.loading ||
          branch.hidden ||
          !branch.expanded
        )
          continue;
        branch.dirty = true;
        schedule(branch);
        remaining--;
        if (!remaining) break;
      }
      armPoll();
    }, 30_000);
  }

  // VS Code can reuse cached children when a branch is reopened. Remember
  // missed runs without asking for traces until the branch is visible.
  function schedule(branch: Branch) {
    if (
      away ||
      !branch.dirty ||
      !branch.expanded ||
      branch.hidden ||
      branch.loading
    )
      return;
    pending.add(branch);
    timer ??= setTimeout(() => {
      timer = undefined;
      const changed = [];
      for (const entry of pending) {
        if (
          !entry.expanded ||
          entry.hidden ||
          entry.loading ||
          !entry.dirty ||
          !available(entry.file)
        )
          continue;
        entry.dirty = false;
        changed.push(entry.file);
      }
      pending.clear();
      if (changed.length) change.fire(changed);
    }, 300);
  }

  function expand(node: RunNode, open: boolean) {
    if (!available(node)) return;
    if ("ref" in node) {
      const branch = branches.get(node.ref.id);
      if (!branch) return;
      branch.expanded = open;
      track(branch);
      schedule(branch);
    } else if ("children" in node) {
      for (const file of node.children) {
        const branch = branches.get(file.ref.id);
        if (!branch) continue;
        branch.hidden = !open;
        track(branch);
        schedule(branch);
      }
    }
  }

  function watch(home: Remote) {
    let stopped = false;
    const types = ["automation_triggered", "automation_reloaded"];
    if (categoryCommand(home, "automation"))
      types.push("category_registry_updated", "entity_registry_updated");
    const subscriptions = types.map((event_type) =>
      home.client
        .subscribe("subscribe_events", { event_type }, (event) => {
          if (
            stopped ||
            !view.visible ||
            home !== current() ||
            !mapping(event) ||
            !mapping(event.data)
          )
            return;
          const { entity_id } = event.data;
          if (event_type === "automation_triggered") {
            const branch =
              typeof entity_id === "string"
                ? branches.get(entity_id)
                : undefined;
            if (branch) {
              if (!branch.file.traceKey) return;
              branch.dirty = true;
              schedule(branch);
              return;
            }
            if (
              typeof entity_id !== "string" ||
              !entity_id.startsWith("automation.") ||
              absent.has(entity_id)
            )
              return;
            absent.add(entity_id);
          } else if (
            event_type !== "automation_reloaded" &&
            !categoryChanged(event_type, event.data)
          )
            return;
          else absent.clear();
          clearTimeout(timer);
          timer = setTimeout(() => void refresh(), 350);
        })
        .catch(() => undefined),
    );
    return () => {
      stopped = true;
      for (const task of subscriptions) void task.then((stop) => stop?.());
    };
  }

  function rest() {
    clearTimeout(pollTimer);
    pollTimer = undefined;
    polling.clear();
    clearTimeout(timer);
    timer = undefined;
    pending.clear();
  }

  function reset() {
    rest();
    branches.clear();
    roots = [];
    active = new WeakSet();
  }

  async function refresh() {
    // A refresh, a hidden view or a reconnect invalidates outstanding requests
    // and command arguments, even if the new home has the same entity IDs.
    if (away) return commands.executeCommand("spook.tryAgain");
    reset();
    const snapshot = active;
    const home = remote;
    voice.say();
    view.description =
      [home?.name, filter !== "All runs" && t(filter)]
        .filter(Boolean)
        .join(" · ") || undefined;
    if (home && home === current() && view.visible) {
      const rows = await automationRoots(home).catch(() => undefined);
      if (snapshot !== active || home !== current() || !view.visible) return;
      if (!rows) {
        absent.clear();
        voice.say(t("Could not load automations. Refresh to retry."));
      } else if (!rows.length) voice.say(t("No automations in this home."));
      else {
        roots = rows;
        for (const row of rows) {
          active.add(row);
          const entries = "children" in row ? row.children : [row];
          for (const file of entries) {
            active.add(file);
            branches.set(file.ref.id, {
              file,
              expanded: false,
              hidden: false,
              dirty: false,
              rows: [],
            });
          }
        }
      }
    }
    change.fire(undefined);
  }

  async function filterRuns() {
    if (away) return tellAway(away);
    const home = remote;
    if (!home || home !== current()) return;
    const picked = await window.showQuickPick(
      runFilters.map((label) => ({
        label: t(label),
        filter: label,
        description: label === filter ? t("Current") : undefined,
      })),
      {
        title: t("Filter Automation Runs"),
        placeHolder: t("Choose an outcome for each automation"),
      },
    );
    if (
      !picked ||
      picked.filter === filter ||
      home !== current() ||
      home !== remote
    )
      return;
    filter = picked.filter;
    await refresh();
  }

  function update() {
    if (away) return;
    if (remote && remote === current() && view.visible)
      stopWatching ??= watch(remote);
    else {
      stopWatching?.();
      stopWatching = undefined;
    }
    void refresh();
  }

  async function select(node: RunNode, action: "edit" | "trace") {
    if (!remote || !available(node)) return;
    if (away) return tellAway(away);
    try {
      if (action === "trace" && "match" in node)
        await takingItsTime(open(remote, node.match));
      if (action === "edit") {
        const file = "file" in node ? node.file : node;
        if ("ref" in file) await edit(remote, file.ref);
      }
    } catch (error) {
      if (available(node))
        void window.showErrorMessage(
          error instanceof Error
            ? error.message
            : t("Could not open this automation."),
        );
    }
  }

  context.subscriptions.push(
    view,
    voice,
    change,
    view.onDidChangeVisibility(update),
    view.onDidCollapseElement(({ element }) => expand(element, false)),
    view.onDidExpandElement(({ element }) => expand(element, true)),
    commands.registerCommand("spook.refreshAutomationRuns", refresh),
    commands.registerCommand("spook.filterAutomationRuns", filterRuns),
    commands.registerCommand("spook.openRecordedRun", (node) =>
      select(node, "trace"),
    ),
    commands.registerCommand("spook.editRunAutomation", (node) =>
      select(node, "edit"),
    ),
    {
      dispose() {
        remote = undefined;
        stopWatching?.();
        reset();
      },
    },
  );
  return (paths: HomeData["icons"], lost?: Away) => {
    if (lost && remote?.home === lost.home) {
      away = lost;
      stopWatching?.();
      stopWatching = undefined;
      rest();
      for (const branch of branches.values()) branch.loading = undefined;
      change.fire(undefined);
      return;
    }

    const next = current();
    away = undefined;
    if (next && next.home === remote?.home) {
      // The rows wait for the fresh ones to take over.
      if (next !== remote) resolveIcon = documentIcons(paths);
    } else if (next !== remote) {
      filter = "All runs";
      stopWatching?.();
      stopWatching = undefined;
      resolveIcon = documentIcons(paths);
      reset();
      absent.clear();
      change.fire(undefined);
    }
    remote = next;
    update();
  };
}
