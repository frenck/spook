import {
  commands,
  Disposable,
  EventEmitter,
  type ExtensionContext,
  type TreeView,
  window,
} from "vscode";

import type { Away } from "../../connection/away.ts";
import { homeName, onHomeNames } from "../../connection/home-name.ts";
import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import { can } from "../../protocol/capabilities.ts";
import { listenTo } from "../../protocol/events.ts";
import { sidebarVoice, tellAway } from "../away-notice.ts";
import { homeClockNotice } from "../home-time.ts";
import { showFailure } from "../open-update.ts";
import { takingItsTime } from "../taking-its-time.ts";
import { tooOldMessage } from "../too-old.ts";
import { askOwnership, type Ownership } from "../workspace/ownership.ts";
import { canKeepMore } from "./keep-more-runs.ts";
import {
  type Fold,
  foldRuns,
  homeRuns,
  itemRuns,
  limitedText,
  type RunFilter,
  type RunItem,
  type RunList,
  type RunRow,
} from "./run-list.ts";
import type { RunMatch } from "./run-matches.ts";
import { type KeepsRow, type Row, rowItem } from "./run-rows.ts";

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

// Home Assistant sends no event when a run is done. Look at a few of the ones
// that are still going at a time.
const recheck = 30_000;
const together = 5;

const note = (label: string): Row => ({ kind: "note", label });

function rowsOf({ matches, limited }: RunList): Row[] {
  return [
    ...foldRuns(matches),
    ...(limited ? [note(limitedText(matches.length))] : []),
    ...(matches.length
      ? [note(t("Home Assistant only has the runs it still keeps."))]
      : []),
  ];
}

// The runs of a home in the sidebar. The list is read when it comes on screen,
// and stands still while it is there: only a refresh, or how a run ended,
// changes it.
class RecentRuns {
  private readonly current: () => Remote | undefined;
  private readonly nameOf: (id: string) => string | undefined;
  private readonly change = new EventEmitter<Row | undefined>();
  private readonly view: TreeView<Row>;
  private readonly voice: ReturnType<typeof sidebarVoice>;

  private remote?: Remote;
  private away?: Away;
  private filter: RunFilter = "all";
  private list?: RunList;
  private rows: Row[] = [];
  // The rows of the home that is on screen. Two homes can have the same key, so
  // a row of the one before opens nothing in this one.
  private issued = new WeakSet<Row>();
  private readonly opened = new Set<string>();
  // What was read last, or tried to. A home that answers late is too late.
  private reading?: object;
  // Runs started since the list was read.
  private newer = false;
  private owners?: Promise<Map<string, Ownership>>;
  private stopWatching?: () => void;
  private timer?: ReturnType<typeof setTimeout>;
  // Which of the runs that are still going to look at next.
  private turn = 0;

  constructor(
    current: () => Remote | undefined,
    nameOf: (id: string) => string | undefined,
  ) {
    this.current = current;
    this.nameOf = nameOf;
    this.view = window.createTreeView<Row>("spook.recentRuns", {
      treeDataProvider: {
        onDidChangeTreeData: this.change.event,
        getTreeItem: (row) => this.treeItem(row),
        getChildren: (row) => {
          if (!row) return this.rows;
          return row.kind === "fold" ? this.children(row) : [];
        },
      },
    });
    this.voice = sidebarVoice(this.view, 3, () => this.rows.length > 0);
  }

  // Everything that has to go with the extension, in the order it goes.
  listen(): Disposable[] {
    const { view } = this;
    return [
      view,
      this.voice,
      onHomeNames(() => this.describe()),
      this.change,
      view.onDidChangeVisibility(() => this.start()),
      view.onDidExpandElement(({ element }) => {
        if (element.kind === "fold") this.opened.add(element.item.id);
      }),
      view.onDidCollapseElement(({ element }) => {
        if (element.kind === "fold") this.opened.delete(element.item.id);
      }),
      new Disposable(() => this.stop()),
    ];
  }

  async refresh() {
    if (this.away) return commands.executeCommand("spook.tryAgain");
    this.stopTimer();
    const home = this.remote;
    const attempt = (this.reading = {});
    this.describe();
    if (!home || home !== this.current() || !this.view.visible) return;
    if (!can(home, "recent.runs")) {
      this.voice.say(tooOldMessage("recentRuns"));
      return;
    }

    const answer = await homeRuns(home, this.filter).catch(() => undefined);
    // Hidden, away or another home. What is there now stays as it is.
    if (attempt !== this.reading || home !== this.current()) return;
    if (!answer) {
      this.voice.say(t("Could not load the runs. Refresh to retry."));
      return;
    }
    this.list = answer;
    this.owners = undefined;
    this.newer = false;
    this.rows = this.issue(rowsOf(answer));
    this.describe();
    this.voice.say(
      this.rows.length ? homeClockNotice(home) : t(nothing[this.filter]),
    );
    this.change.fire(undefined);
    this.recheckLater();
  }

  async chooseFilter() {
    if (this.away) return tellAway(this.away);
    const home = this.remote;
    if (!home || home !== this.current()) return;
    const picked = await window.showQuickPick(
      (Object.keys(filters) as RunFilter[]).map((choice) => ({
        label: t(filters[choice]),
        description: choice === this.filter ? t("Current") : undefined,
        choice,
      })),
      { title: t("Filter Recent Runs") },
    );
    if (!picked || picked.choice === this.filter) return;
    if (home !== this.current() || home !== this.remote || this.away) return;
    this.filter = picked.choice;
    await this.refresh();
  }

  // Does something with a row, over the connection of now. A row can outlive
  // the connection it came over, and still belongs to the same home.
  async act(row: Row, work: (home: Remote) => Promise<unknown>) {
    if (this.away) {
      void tellAway(this.away);
      return;
    }
    const home = this.remote;
    if (!home || home !== this.current() || !this.issued.has(row)) return;
    try {
      await takingItsTime(work(home));
    } catch (error) {
      if (home === this.current())
        showFailure(error, t("Could not open this automation or script."));
    }
  }

  ownersOf(home: Remote) {
    const asked = (this.owners ??= askOwnership(home).catch((error) => {
      // No answer is not the same as a home where everything can be changed.
      if (this.owners === asked) this.owners = undefined;
      throw error;
    }));
    return asked;
  }

  // Another connection, the same one with other names, or none for a while.
  connect(lost?: Away) {
    if (lost && this.remote?.home === lost.home) {
      this.away = lost;
      this.stop();
      this.change.fire(undefined);
      return;
    }

    const next = this.current();
    const isBack = !!this.away && next?.home === this.remote?.home;
    this.away = undefined;
    if (next?.home !== this.remote?.home) {
      this.forget();
      this.change.fire(undefined);
    }
    const isSame = next === this.remote && !isBack;
    this.remote = next;
    if (isBack && this.list && next) {
      this.resume(next);
      return;
    }
    // Names come in while a home starts. The rows stay where they are.
    if (isSame) this.change.fire(undefined);
    if (!isSame || !this.stopWatching) this.start();
    this.describe();
  }

  // The rows are as they were before the home was away. What happened since is
  // a refresh away, except for how the runs that were still going ended.
  private resume(home: Remote) {
    this.stop();
    this.newer = true;
    this.describe();
    this.change.fire(undefined);
    if (!this.view.visible) return;
    this.reading = {};
    this.watch(home);
    void this.finish().then(() => this.recheckLater());
  }

  // Runs are only read while the list is on screen.
  private start() {
    if (this.away) return;
    this.stop();
    const { remote } = this;
    if (!remote || remote !== this.current() || !this.view.visible) return;
    this.watch(remote);
    void this.refresh();
  }

  private stop() {
    this.reading = undefined;
    this.stopTimer();
    this.stopWatching?.();
    this.stopWatching = undefined;
  }

  private stopTimer() {
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  private forget() {
    this.stop();
    this.rows = [];
    this.list = undefined;
    this.owners = undefined;
    this.newer = false;
    this.filter = "all";
    this.opened.clear();
    this.issued = new WeakSet();
    this.voice.say();
  }

  private watch(home: Remote) {
    const started = ["automation_triggered", "script_started"];
    this.stopWatching = listenTo(home.client, started, () => {
      if (this.newer || !this.list || home !== this.current()) return;
      this.newer = true;
      this.describe();
    });
  }

  private describe() {
    const { remote, filter } = this;
    this.view.description =
      [
        remote && homeName(remote),
        filter !== "all" && t(filters[filter]),
        this.newer && t("Refresh for newer runs"),
      ]
        .filter(Boolean)
        .join(" · ") || undefined;
  }

  private treeItem(row: Row) {
    const { remote, away } = this;
    return rowItem(
      row,
      remote && {
        home: remote,
        away,
        nameOf: ({ id }) => this.nameOf(id) ?? id,
        isOpen: ({ item }) => this.opened.has(item.id),
      },
    );
  }

  private issue(rows: Row[]) {
    for (const row of rows) this.issued.add(row);
    return rows;
  }

  private async children(fold: Fold): Promise<Row[]> {
    if (!this.issued.has(fold)) return [];
    const runs = this.issue(
      fold.runs.map((match) => ({ kind: "run", match, folded: true })),
    );
    const last = await this.keepsRow(fold);
    if (!this.issued.has(fold)) return [];
    return last ? [...runs, ...this.issue([last])] : runs;
  }

  private async keepsRow(fold: Fold): Promise<KeepsRow | undefined> {
    const { list, remote } = this;
    const { item, runs } = fold;
    // Runs that are not in here can be older than the last one that is.
    if (this.away || !remote || !list || list.limited || this.filter !== "all")
      return;
    const keeps = list.keeps.get(item.id);
    if (keeps === undefined || !canKeepMore(keeps)) return;

    // Without the owners there is no row to offer, and the runs are all there.
    const owners = await this.ownersOf(remote).catch(() => undefined);
    const source = owners?.get(item.id)?.source;
    if (!source) return;
    const managed = source === "managed";
    return { kind: "keeps", item, key: runs[0].key, keeps, managed };
  }

  private unfinished() {
    return this.rows.filter(
      (row): row is RunRow =>
        row.kind === "run" && row.match.run.outcome === "Running",
    );
  }

  private recheckLater() {
    // Without a reading, this stopped while an answer was on its way.
    if (this.timer || !this.reading || this.away || !this.view.visible) return;
    if (!this.unfinished().length) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.finish().then(() => this.recheckLater());
    }, recheck);
  }

  // Only says what became of a run, on the line it already has.
  private async finish() {
    const home = this.remote;
    if (!home || home !== this.current()) return;

    // One answer has every run of an item.
    const items = new Map<string, RunRow[]>();
    for (const row of this.unfinished()) {
      const item = row.match.domain + "." + row.match.key;
      items.set(item, [...(items.get(item) ?? []), row]);
    }
    const open = [...items.values()];
    const batch = Array.from(
      { length: Math.min(together, open.length) },
      (_, index) => open[(this.turn + index) % open.length],
    );
    this.turn += together;
    await Promise.all(batch.map((rows) => this.finishItem(home, rows)));
  }

  private async finishItem(home: Remote, rows: RunRow[]) {
    const attempt = this.reading;
    const [{ match: item }] = rows;
    // A run that cannot be read again stays in the list as it was.
    const answer = await itemRuns(home, item, item.key).catch(() => undefined);
    if (!answer || attempt !== this.reading) return;
    if (this.away || home !== this.current()) return;

    for (const row of rows) {
      const { match } = row;
      const now = answer.matches.find(({ run }) => run.id === match.run.id);
      if (now?.run.outcome === "Running") continue;
      // Older than what is in the answer, so it can still be there.
      if (!now && answer.limited) continue;

      // How a run ended that is no longer kept, is not known.
      row.match = now ?? {
        ...match,
        run: { ...match.run, outcome: "Unknown outcome" },
      };
      this.change.fire(row);
    }
  }
}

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
  const recent = new RecentRuns(current, nameOf);

  async function editItem(home: Remote, item: RunItem) {
    const source = (await recent.ownersOf(home)).get(item.id)?.source;
    if (home === current()) await edit(home, item, source === "file");
  }

  context.subscriptions.push(
    ...recent.listen(),
    commands.registerCommand("spook.refreshRecentRuns", () => recent.refresh()),
    commands.registerCommand("spook.filterRecentRuns", () =>
      recent.chooseFilter(),
    ),
    commands.registerCommand("spook.openRecordedRun", (row?: Row) => {
      if (row?.kind !== "run") return;
      return recent.act(row, (home) => open(home, row.match));
    }),
    commands.registerCommand("spook.editRunDocument", (row?: Row) => {
      if (!row || row.kind === "note") return;
      const item = row.kind === "run" ? row.match : row.item;
      return recent.act(row, (home) => editItem(home, item));
    }),
    // Not contributed: the line below the oldest run has it.
    commands.registerCommand("spook.keepMoreRuns", (row?: Row) => {
      if (row?.kind !== "keeps" || !row.managed) return;
      const { item, key, keeps } = row;
      return recent.act(row, (home) => keepMore(home, item, key, keeps));
    }),
  );
  return (lost?: Away) => recent.connect(lost);
}
