import { countText, listText, locale, t } from "../../i18n.ts";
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
import { homeClockNotice, homeMoment } from "../home-time.ts";
import { showFailure } from "../open-update.ts";
import { takingItsTime } from "../taking-its-time.ts";
import { tooOldMessage } from "../too-old.ts";
import { homeName, onHomeNames } from "../../connection/home-name.ts";
import type { Remote } from "../../connection/session.ts";
import { askOwnership, type Ownership } from "../workspace/ownership.ts";
import { canKeepMore, keepsSource, keepsText } from "./keep-more-runs.ts";
import type { RunMatch } from "./run-matches.ts";
import {
  foldRuns,
  homeRuns,
  itemRuns,
  limitedText,
  runIcon,
  type Fold,
  type RunFilter,
  type RunItem,
  type RunList,
  type RunRow,
} from "./run-list.ts";
import { runDuration, runTimestamp } from "./trace-data.ts";

type Row =
  | Fold
  | RunRow
  | { kind: "note"; label: string }
  // Below the oldest run of one item. Not every item is ours to change.
  | { kind: "keeps"; item: RunItem; key: string; keeps: number; ours: boolean };

const filters: Record<RunFilter, string> = {
  all: "Everything",
  errors: "Only errors",
  conditions: "Only runs a condition stopped",
};

const nothing: Record<RunFilter, string> = {
  all: "Home Assistant keeps no runs right now.",
  errors: "None of the runs that Home Assistant still keeps ended in an error.",
  conditions:
    "None of the runs that Home Assistant still keeps was stopped by a condition.",
};

// A run that is still going says when it is done to nobody. Look at a few of
// them at a time.
const recheck = 30_000;
const together = 5;

export function registerRecentRuns(
  context: ExtensionContext,
  current: () => Remote | undefined,
  nameOf: (id: string) => string | undefined,
  edit: (remote: Remote, item: RunItem, inFile: boolean) => Promise<unknown>,
  open: (remote: Remote, match: RunMatch) => Promise<void>,
  keepMore: (
    remote: Remote,
    item: RunItem,
    key: string,
    keeps: number,
  ) => Promise<void>,
) {
  const change = new EventEmitter<Row | undefined>();
  let remote: Remote | undefined;
  let away: Away | undefined;
  let filter: RunFilter = "all";
  let rows: Row[] = [];
  let list: RunList | undefined;
  // What was read last, or tried to. A home that answers late is too late.
  let reading: object | undefined;
  // Nothing moves while somebody looks. This says that there is more.
  let newer = false;
  const opened = new Set<string>();
  // The rows of the home that is on screen. Two homes can have the same key, so
  // a row of the one before opens nothing in this one.
  let issued = new WeakSet<Row>();
  let owners: Promise<Map<string, Ownership>> | undefined;
  let stopWatching: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function ownersOf(home: Remote) {
    const asked = (owners ??= askOwnership(home).catch((error) => {
      // No answer is not the answer that nobody owns anything.
      if (owners === asked) owners = undefined;
      throw error;
    }));
    return asked;
  }

  function name({ id }: RunItem) {
    return nameOf(id) ?? id;
  }

  function outcome({ run }: RunMatch) {
    // Every other outcome is recorded, so it stays true.
    return wasState(t(run.outcome), run.outcome === "Running" && !!away);
  }

  function runRow(home: Remote, row: RunRow) {
    const { match } = row;
    const { run } = match;
    const moment = homeMoment(home, run.start);
    const duration = runDuration(run);
    const item = row.folded
      ? new TreeItem(outcome(match))
      : new TreeItem(name(match));
    item.id = "run/" + match.id + "/" + run.id;
    item.contextValue = "spook.recordedRun";
    item.description = [
      !row.folded && outcome(match),
      moment,
      duration,
      row.folded && run.trigger,
    ]
      .filter(Boolean)
      .join(" · ");
    const details = [
      name(match),
      name(match) !== match.id && match.id,
      outcome(match),
      runTimestamp(home, run),
      duration ??
        (run.outcome === "Running" ? undefined : t("Duration unavailable")),
      run.trigger ?? t("Trigger unavailable"),
    ].filter(Boolean);
    item.tooltip = details.join("\n");
    item.accessibilityInformation = accessible(...details);
    item.iconPath = new ThemeIcon(runIcon(match));
    item.command = {
      command: "spook.openRecordedRun",
      title: t("Open Recorded Run"),
      arguments: [row],
    };
    return item;
  }

  function foldRow(home: Remote, fold: Fold) {
    const item = new TreeItem(
      name(fold.item),
      opened.has(fold.item.id)
        ? TreeItemCollapsibleState.Expanded
        : TreeItemCollapsibleState.Collapsed,
    );
    item.id = "fold/" + fold.item.id;
    item.contextValue = "spook.foldedRuns";
    item.description = countText(
      fold.runs.length,
      "{0} time, last at {1}",
      "{0} times, last at {1}",
      homeMoment(home, fold.runs[0].run.start),
    );
    const counts = new Map<string, number>();
    for (const match of fold.runs)
      counts.set(outcome(match), (counts.get(outcome(match)) ?? 0) + 1);
    const breakdown = listText(
      [...counts].map(
        ([label, count]) => label + " ×" + count.toLocaleString(locale),
      ),
    );
    const details = [
      name(fold.item),
      name(fold.item) !== fold.item.id && fold.item.id,
      item.description,
      breakdown,
    ];
    item.tooltip = details.filter(Boolean).join("\n");
    item.accessibilityInformation = accessible(...details);
    item.iconPath = new ThemeIcon("history");
    return item;
  }

  function treeItem(row: Row) {
    if (row.kind === "note") return new TreeItem(row.label);
    if (row.kind === "keeps") {
      const sentence = keepsText(row.item.domain, row.keeps);
      if (row.ours) {
        const item = new TreeItem(t("Keep More Runs…"));
        item.description = item.tooltip = sentence;
        item.accessibilityInformation = accessible(
          item.label as string,
          sentence,
        );
        item.iconPath = new ThemeIcon("add");
        item.command = {
          command: "spook.keepMoreRuns",
          title: t("Keep More Runs…"),
          arguments: [row],
        };
        return item;
      }

      const item = new TreeItem(sentence);
      item.tooltip = keepsSource();
      item.accessibilityInformation = accessible(sentence, item.tooltip);
      item.command = {
        command: "spook.editRunDocument",
        title: t("Open YAML File"),
        arguments: [row],
      };
      return item;
    }
    if (!remote) return new TreeItem("");
    return row.kind === "fold" ? foldRow(remote, row) : runRow(remote, row);
  }

  function issue(given: Row[]) {
    for (const row of given) issued.add(row);
    return given;
  }

  async function children(fold: Fold): Promise<Row[]> {
    if (!issued.has(fold)) return [];
    const runs = issue(
      fold.runs.map((match) => ({ kind: "run", match, folded: true })),
    );
    const keeps = list?.keeps.get(fold.item.id);
    const home = remote;
    // Runs that are not in here can be older than the last one that is.
    if (away || !home || !list || list.limited || filter !== "all") return runs;
    if (keeps === undefined || !canKeepMore(keeps)) return runs;

    const known = await ownersOf(home).catch(() => undefined);
    const source = known?.get(fold.item.id)?.source;
    if (!issued.has(fold)) return [];
    if (!source) return runs;
    const last: Row = {
      kind: "keeps",
      item: fold.item,
      key: fold.runs[0].key,
      keeps,
      ours: source === "managed",
    };
    return [...runs, ...issue([last])];
  }

  const view = window.createTreeView<Row>("spook.recentRuns", {
    treeDataProvider: {
      onDidChangeTreeData: change.event,
      getTreeItem: treeItem,
      getChildren: (row) =>
        !row ? rows : row.kind === "fold" ? children(row) : [],
    },
  });
  const voice = sidebarVoice(view, 3, () => rows.length > 0);

  function describe() {
    view.description =
      [
        remote && homeName(remote),
        filter !== "all" && t(filters[filter]),
        newer && t("Refresh for newer runs"),
      ]
        .filter(Boolean)
        .join(" · ") || undefined;
  }

  function layOut(answer: RunList) {
    const notes: Row[] = [];
    if (answer.limited)
      notes.push({
        kind: "note",
        label: limitedText(answer.matches.length),
      });
    if (answer.matches.length)
      notes.push({
        kind: "note",
        label: t("Home Assistant only has the runs it still keeps."),
      });
    return [...foldRuns(answer.matches), ...notes];
  }

  async function refresh() {
    if (away) return commands.executeCommand("spook.tryAgain");
    clearTimeout(timer);
    timer = undefined;
    const home = remote;
    const attempt = (reading = {});
    describe();
    if (!home || home !== current() || !view.visible) return;
    if (!home.client.result.capabilities.includes("recent.runs")) {
      voice.say(tooOldMessage("recentRuns"));
      return;
    }

    const answer = await homeRuns(home, filter).catch(() => undefined);
    // Hidden, away or another home. What is there now stays as it is.
    if (attempt !== reading || home !== current()) return;
    if (!answer) {
      voice.say(t("Could not load the runs. Refresh to retry."));
      return;
    }
    list = answer;
    owners = undefined;
    newer = false;
    rows = issue(layOut(answer));
    describe();
    voice.say(rows.length ? homeClockNotice(home) : t(nothing[filter]));
    change.fire(undefined);
    recheckLater();
  }

  function unfinished() {
    return rows.filter(
      (row): row is RunRow =>
        row.kind === "run" && row.match.run.outcome === "Running",
    );
  }

  function recheckLater() {
    // Without a reading, this stopped while an answer was on its way.
    if (timer || !reading || away || !view.visible || !unfinished().length)
      return;
    timer = setTimeout(async () => {
      timer = undefined;
      await finish();
      recheckLater();
    }, recheck);
  }

  // Only says what became of a run, on the line it already has.
  let turn = 0;
  async function finish() {
    const home = remote;
    const attempt = reading;
    if (!home || home !== current()) return;

    // One answer has every run of an item.
    const items = new Map<string, RunRow[]>();
    for (const row of unfinished()) {
      const item = row.match.domain + "." + row.match.key;
      items.set(item, [...(items.get(item) ?? []), row]);
    }
    const open = [...items.values()];
    const batch = Array.from(
      { length: Math.min(together, open.length) },
      (_, index) => open[(turn + index) % open.length],
    );
    turn += together;
    await Promise.all(
      batch.map(async (going) => {
        const [{ match: item }] = going;
        const answer = await itemRuns(home, item, item.key).catch(
          () => undefined,
        );
        if (!answer || attempt !== reading || away || home !== current())
          return;
        for (const row of going) {
          const { match } = row;
          const now = answer.matches.find(({ run }) => run.id === match.run.id);
          if (now?.run.outcome === "Running") continue;
          // Older than what is in the answer, so it can still be there.
          if (!now && answer.limited) continue;

          // No longer kept, so nobody can say how it ended.
          row.match = now ?? {
            ...match,
            run: { ...match.run, outcome: "Unknown outcome" },
          };
          change.fire(row);
        }
      }),
    );
  }

  function watch(home: Remote) {
    let stopped = false;
    const subscriptions = ["automation_triggered", "script_started"].map(
      (event_type) =>
        home.client
          .subscribe("subscribe_events", { event_type }, () => {
            if (stopped || newer || !list || home !== current()) return;
            newer = true;
            describe();
          })
          .catch(() => undefined),
    );
    return () => {
      stopped = true;
      for (const task of subscriptions) void task.then((stop) => stop?.());
    };
  }

  function rest() {
    reading = undefined;
    clearTimeout(timer);
    timer = undefined;
    stopWatching?.();
    stopWatching = undefined;
  }

  function forget() {
    rest();
    rows = [];
    list = undefined;
    owners = undefined;
    newer = false;
    filter = "all";
    opened.clear();
    issued = new WeakSet();
    voice.say();
  }

  // Nothing reads runs for a list that nobody sees.
  function visibility() {
    if (away) return;
    rest();
    if (!remote || remote !== current() || !view.visible) return;
    stopWatching = watch(remote);
    void refresh();
  }

  async function filterRuns() {
    if (away) return tellAway(away);
    const home = remote;
    if (!home || home !== current()) return;
    const picked = await window.showQuickPick(
      (Object.keys(filters) as RunFilter[]).map((choice) => ({
        label: t(filters[choice]),
        description: choice === filter ? t("Current") : undefined,
        choice,
      })),
      { title: t("Filter Recent Runs") },
    );
    if (!picked || picked.choice === filter) return;
    if (home !== current() || home !== remote || away) return;
    filter = picked.choice;
    await refresh();
  }

  // A row can outlive its connection. It still belongs to the same home.
  function usable() {
    if (away) {
      void tellAway(away);
      return;
    }
    return remote === current() ? remote : undefined;
  }

  async function act(row: Row, work: (home: Remote) => Promise<unknown>) {
    const home = usable();
    if (!home || !issued.has(row)) return;
    try {
      await takingItsTime(work(home));
    } catch (error) {
      if (home === current())
        showFailure(error, t("Could not open this automation or script."));
    }
  }

  context.subscriptions.push(
    view,
    voice,
    onHomeNames(describe),
    change,
    view.onDidChangeVisibility(visibility),
    view.onDidExpandElement(({ element }) => {
      if (element.kind === "fold") opened.add(element.item.id);
    }),
    view.onDidCollapseElement(({ element }) => {
      if (element.kind === "fold") opened.delete(element.item.id);
    }),
    commands.registerCommand("spook.refreshRecentRuns", refresh),
    commands.registerCommand("spook.filterRecentRuns", filterRuns),
    commands.registerCommand("spook.openRecordedRun", (row?: Row) =>
      row?.kind === "run"
        ? act(row, (home) => open(home, row.match))
        : undefined,
    ),
    commands.registerCommand("spook.editRunDocument", (row?: Row) => {
      if (!row || row.kind === "note") return;
      return act(row, async (home) => {
        const item = row.kind === "run" ? row.match : row.item;
        const source = (await ownersOf(home)).get(item.id)?.source;
        if (home === current()) await edit(home, item, source === "file");
      });
    }),
    // Not contributed: the line below the oldest run has it.
    commands.registerCommand("spook.keepMoreRuns", (row?: Row) =>
      row?.kind === "keeps" && row.ours
        ? act(row, (home) => keepMore(home, row.item, row.key, row.keeps))
        : undefined,
    ),
    { dispose: rest },
  );

  return (lost?: Away) => {
    if (lost && remote?.home === lost.home) {
      away = lost;
      rest();
      change.fire(undefined);
      return;
    }

    const next = current();
    const back = !!away && next?.home === remote?.home;
    away = undefined;
    if (next?.home !== remote?.home) {
      forget();
      change.fire(undefined);
    }
    const same = next === remote && !back;
    remote = next;
    if (back && list && next) {
      // The rows are as somebody left them. What happened since is a refresh
      // away, except for how the runs that were still going ended.
      rest();
      newer = true;
      describe();
      change.fire(undefined);
      if (!view.visible) return;
      reading = {};
      stopWatching = watch(next);
      void finish().then(recheckLater);
      return;
    }
    // Names come in while a home starts. The rows stay where they are.
    if (same) change.fire(undefined);
    if (!same || !stopWatching) visibility();
    describe();
  };
}
