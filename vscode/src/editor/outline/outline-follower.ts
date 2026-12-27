import {
  type Disposable,
  languages,
  type TextDocument,
  type TextDocumentContentChangeEvent,
  type TextEditorSelectionChangeEvent,
  type Uri,
  window,
} from "vscode";

import type { Away } from "../../connection/away.ts";
import type { Remote } from "../../connection/session.ts";
import { setContext } from "../../context-key.ts";
import { t } from "../../i18n.ts";
import {
  type CompletionSource,
  type ResolveSource,
  yamlSelector,
} from "../completion/source.ts";
import type { Draft } from "../drafts/draft.ts";
import type { RunMatch } from "../runs/run-matches.ts";
import { rangeOf } from "../yaml/ranges.ts";
import type { Span } from "../yaml/spans.ts";
import { covers, type outlineDocument } from "./content.ts";
import { indexNodes, type Node, outlineNodes } from "./nodes.ts";
import { movePin, type Pin, type Target } from "./pin.ts";
import { problemGroup } from "./problems.ts";
import { readOutline } from "./read-outline.ts";
import { type RecentRun, watchRuns } from "./recent-runs.ts";
import { resolvedTargets } from "./resolved-targets.ts";
import { outlineStates } from "./states.ts";
import { createOutlineView } from "./view.ts";

// Typing and moving the cursor settle before the YAML is read again.
const settle = 300;

const noDocument = t("Open an item from Home or a linked configuration file.");
const nothingFound = t("No triggers, entities or dependencies found yet.");
const noStates = t("Entity states are not available.");

// The outline on screen, with what it takes to tell when it went stale.
type Following = Target & {
  key: string;
  version: number;
  title?: string;
  source: CompletionSource;
  nodes: Node[];
  problems?: Node;
  targets?: Node;
  draft?: Draft;
  places: ReadonlyMap<string, Span>;
  remote?: Remote;
  ids: string[];
};

// The last runs of the draft on screen, kept up to date until it stops.
type History = {
  draft: Draft;
  remote: Remote;
  rows?: RecentRun[];
  stop: () => void;
};

type OutlineHost = {
  resolve: ResolveSource;
  current: () => Remote | undefined;
  lookup: (uri: Uri) => Draft | undefined;
  open: (remote: Remote, match: RunMatch) => Promise<void>;
};

function fileName(doc: TextDocument) {
  // VS Code already decoded the path, so a percent in it is part of the name.
  return doc.uri.path.split("/").pop() ?? "";
}

function activeTarget(): Target | undefined {
  const editor = window.activeTextEditor;
  if (!editor || languages.match(yamlSelector, editor.document) <= 0) return;
  return {
    doc: editor.document,
    offset: editor.document.offsetAt(editor.selection.active),
  };
}

// Shows the outline of the active managed or linked document in a view of its
// own, or of the document that is pinned there.
export class OutlineFollower implements Disposable {
  readonly view = createOutlineView();

  private readonly host: OutlineHost;
  private readonly monitor: ReturnType<typeof outlineStates>;
  private following: Following | undefined;
  private pinned: Pin | undefined;
  private history: History | undefined;
  // Another number means that a newer reading started.
  private generation = 0;
  private settling: ReturnType<typeof setTimeout> | undefined;
  private home: string | undefined;

  constructor(host: OutlineHost) {
    this.host = host;
    this.home = host.current()?.home;
    this.monitor = outlineStates(
      () => (this.onScreen ? host.current() : undefined),
      (source, states) => {
        if (this.following?.source !== source || !this.onScreen) return;
        if (this.following.remote !== host.current()) return;
        this.view.tree.message = states ? undefined : t(noStates);
        this.view.update(states);
      },
    );
    this.setPinned(undefined);
  }

  async update(force = false) {
    const run = ++this.generation;
    // A hidden view reads nothing. Showing it brings it up to date.
    if (!this.onScreen) return;
    const target = this.pinned ?? activeTarget() ?? this.otherConnection();
    if (!target) return this.showPrevious();

    const { current } = this.host;
    const remote = current();
    const stale = () => run !== this.generation || current() !== remote;
    const source = await this.resolveSafely(target);
    if (stale()) return;
    // The document moved on while it was resolved. Its next read follows.
    if (source && !source.current()) return;
    if (!this.movePinTo(source)) return this.unpin();
    if (!source) return this.showPrevious(target);

    const { doc } = target;
    const key = [doc.uri, doc.version, source.start, source.kind, remote?.home]
      .map(String)
      .join("|");
    const { following } = this;
    if (!force && following?.key === key && following.source.current()) {
      void this.monitor.follow(following.source, following.ids);
      return;
    }

    const managed = !!remote && doc.uri.scheme === "spook";
    const { content, parsed } = await readOutline(source, managed);
    if (stale() || !source.current()) return;
    const nodes = outlineNodes(
      content,
      (offset) => doc.positionAt(offset).line + 1,
    );
    const { places, entities } = indexNodes(nodes);
    await this.monitor.follow(source, entities);
    if (stale() || !source.current()) return;

    const shown = {
      ...target,
      key,
      version: doc.version,
      title: content.title,
      source,
      nodes,
      draft: this.host.lookup(doc.uri),
      places,
      ids: entities,
      remote,
    };
    this.following = shown;
    this.followDetails(shown, parsed);
    this.readProblems(shown);
    this.describe();
  }

  updateLater() {
    clearTimeout(this.settling);
    this.settling = setTimeout(() => void this.update(), settle);
  }

  refresh() {
    this.stopHistory();
    return this.update(true);
  }

  // The home connected, left or changed, or its configuration did.
  refreshHome(away?: Away) {
    const { following, pinned } = this;
    const remote = this.host.current();
    const home = remote?.home ?? away?.home;
    // A home that is away, or back, does not change what the document says.
    const stays = this.home === home;
    this.home = home;
    if (!stays) this.clear();
    else if (following && following.remote !== remote) this.stopHistory();
    else if (!remote) this.monitor.stop();
    else if (following && following.version !== following.doc.version)
      return this.updateLater();
    // Configuration changes also arrive here on each local YAML edit. A
    // pinned managed draft and its live subscriptions don't depend on them.
    else if (
      pinned?.doc.uri.scheme === "spook" &&
      following?.doc === pinned.doc &&
      this.isCurrent(following)
    )
      return;
    void this.update(true);
  }

  visibilityChanged() {
    if (this.onScreen) {
      void this.update(true);
      return;
    }
    this.generation++;
    this.stopHistory();
    this.monitor.stop();
  }

  editorChanged() {
    if (!this.pinned) void this.update();
  }

  // A linked file holds many automations. Moving within the one on screen
  // needs no new reading.
  selectionChanged({ textEditor, selections }: TextEditorSelectionChangeEvent) {
    if (this.pinned || textEditor !== window.activeTextEditor) return;
    const { following } = this;
    const { document } = textEditor;
    const offset = document.offsetAt(selections[0].active);
    if (
      following?.doc !== document ||
      following.version !== document.version ||
      !covers(following.source, offset)
    )
      return this.updateLater();

    // A slower request for another section must not take over.
    this.generation++;
    clearTimeout(this.settling);
    if (this.onScreen)
      void this.monitor.follow(following.source, following.ids);
  }

  textChanged(
    doc: TextDocument,
    changes: readonly TextDocumentContentChangeEvent[],
  ) {
    const { pinned } = this;
    const open = pinned?.doc ?? window.activeTextEditor?.document;
    if (doc !== open || !changes.length) return;
    if (pinned?.section) {
      this.generation++;
      const moved = movePin(pinned, changes);
      if (!moved) return this.unpin();
      this.pinned = moved;
    }
    this.updateLater();
  }

  closed(doc: TextDocument) {
    if (this.pinned?.doc === doc) this.unpin();
    else if (this.following?.doc === doc) void this.update();
  }

  diagnosticsChanged(uris: readonly Uri[]) {
    const { following } = this;
    if (!following) return;
    const uri = following.doc.uri.toString();
    if (uris.some((changed) => changed.toString() === uri))
      this.readProblems(following, true);
  }

  pin() {
    if (this.pinned) return;
    const { following } = this;
    if (
      !following ||
      following.doc.isClosed ||
      following.version !== following.doc.version
    ) {
      void window.showInformationMessage(
        t(
          "Open an item from Home or a linked configuration file to pin its outline.",
        ),
      );
      return;
    }
    const { doc, source, offset } = following;
    const { kind, start } = source;
    this.setPinned(
      source.documentEntities && (kind === "automation" || kind === "script")
        ? {
            doc,
            offset: start,
            section: { kind, end: start + source.text.trimEnd().length },
          }
        : { doc, offset },
    );
    void this.update();
  }

  unpin() {
    if (!this.pinned) return;
    this.setPinned(undefined);
    void this.update(true);
  }

  async reveal(key: unknown, id: unknown, start?: unknown) {
    const shown = this.following;
    // The outline is also drawn again when states, problems or runs arrive.
    // A row from just before that still works, as long as the text is the same.
    if (!shown || key !== shown.key) return;

    // Offsets belong to the text they were read from. Never guess after an edit.
    const { doc } = shown;
    if (doc.isClosed || doc.version !== shown.version) {
      void this.update(true);
      return;
    }
    const place = typeof id === "string" ? shown.places.get(id) : undefined;
    if (!place) return this.openRun(shown, id);
    // An ID can move on to another place, like the second use of an entity.
    if (place.start !== start) return;
    try {
      await window.showTextDocument(doc, {
        selection: rangeOf(doc, place),
        viewColumn: window.visibleTextEditors.find(
          (editor) => editor.document === doc,
        )?.viewColumn,
        preview: false,
      });
    } catch {
      void window.showErrorMessage(t("Could not open {0}.", fileName(doc)));
    }
  }

  dispose() {
    this.generation++;
    this.stopHistory();
    clearTimeout(this.settling);
    this.monitor.stop();
    this.following = undefined;
    this.pinned = undefined;
    this.view.tree.dispose();
    this.view.changes.dispose();
  }

  private get onScreen() {
    return this.view.visible && window.state.focused;
  }

  private isCurrent(shown: Following) {
    return (
      this.following === shown &&
      this.onScreen &&
      this.host.current() === shown.remote &&
      shown.source.current() &&
      !shown.doc.isClosed
    );
  }

  private async resolveSafely({ doc, offset }: Target) {
    try {
      return await this.host.resolve(doc, offset);
    } catch {
      // A document that cannot be read has no outline, like one of another kind.
      return;
    }
  }

  // Whether what is pinned is still there. Its end moves along with the text.
  private movePinTo(source: CompletionSource | undefined) {
    const { pinned } = this;
    if (!pinned?.section) return true;
    if (
      !source ||
      source.kind !== pinned.section.kind ||
      source.start !== pinned.offset ||
      !covers(source, pinned.section.end)
    )
      return false;
    pinned.section.end = source.start + source.text.trimEnd().length;
    return true;
  }

  // The home dropped or is back while something else is active. The document
  // on screen has to be read again, now without or with the home.
  private otherConnection(): Target | undefined {
    const { following } = this;
    if (!following || following.doc.isClosed) return;
    if (following.remote !== this.host.current()) return following;
  }

  // A log, a web view or a Python file has no outline to offer. The last
  // document keeps its outline until it is closed, or replaced by another.
  private showPrevious(target?: Target) {
    const previous = this.following;
    if (
      this.pinned ||
      !previous ||
      previous.remote !== this.host.current() ||
      previous.doc.isClosed ||
      previous.doc === target?.doc ||
      !previous.source.current()
    )
      return this.clear();

    void this.monitor.follow(previous.source, previous.ids);
    if (!this.history && previous.draft) this.followDetails(previous);
    this.readProblems(previous);
  }

  private clear() {
    this.stopHistory();
    this.following = undefined;
    this.monitor.stop();
    this.view.show(undefined, undefined, t(noDocument));
    this.describe();
  }

  private describe() {
    const { following } = this;
    this.view.tree.description =
      following &&
      [following.title, fileName(following.doc), this.pinned && t("Pinned")]
        .filter(Boolean)
        .join(" · ");
  }

  private setPinned(target: Pin | undefined) {
    this.pinned = target;
    void setContext("spook.outlinePinned", target !== undefined);
    this.describe();
  }

  private paint(shown: Following) {
    if (!this.isCurrent(shown)) return;
    const { history, monitor } = this;
    const nodes = [...shown.nodes];
    if (shown.problems) nodes.unshift(shown.problems);
    if (shown.targets) nodes.push(shown.targets);
    if (history && history.draft === shown.draft && history.rows?.length)
      nodes.push({
        id: "runs",
        label: t("Recent runs"),
        description: String(history.rows.length),
        icon: "history",
        children: history.rows,
      });
    shown.places = indexNodes(nodes).places;

    const withoutStates =
      shown.ids.length && !monitor.states && !monitor.pending;
    let message = withoutStates ? t(noStates) : undefined;
    if (!nodes.length) message = t(nothingFound);
    this.view.show({ key: shown.key, nodes }, monitor.states, message);
  }

  private readProblems(shown: Following, onlyWhenChanged = false) {
    if (!this.isCurrent(shown)) return;
    const next = problemGroup(
      shown.doc,
      shown.source,
      languages.getDiagnostics(shown.doc.uri),
    );
    // Other extensions and other sections of this file also fire diagnostics.
    // Compare just the bounded Problems group before rebuilding the whole tree.
    if (
      onlyWhenChanged &&
      JSON.stringify(next) === JSON.stringify(shown.problems)
    )
      return;
    shown.problems = next;
    this.paint(shown);
  }

  // What only the home knows of a draft: its last runs, and the entities that
  // its targets reach.
  private followDetails(
    shown: Following,
    parsed?: ReturnType<typeof outlineDocument>,
  ) {
    const { remote, draft, source } = shown;
    const { history } = this;
    if (history && (history.remote !== remote || history.draft !== draft))
      this.stopHistory();
    if (
      !draft ||
      !remote ||
      !source.data ||
      draft.home !== remote.home ||
      draft.kind === "dashboard"
    )
      return;
    if (!this.history && !draft.isNew) this.followRuns(remote, draft);

    void resolvedTargets(
      remote,
      source,
      () => !this.isCurrent(shown),
      parsed?.doc,
    )
      .then((targets) => {
        if (!targets || !this.isCurrent(shown)) return;
        shown.targets = targets;
        shown.ids = indexNodes([...shown.nodes, targets]).entities;
        void this.monitor.follow(source, shown.ids);
        this.paint(shown);
      })
      // Without an answer the outline shows what the YAML says.
      .catch(() => undefined);
  }

  private followRuns(remote: Remote, draft: Draft) {
    const stop = watchRuns(remote, draft, (rows) => {
      const { history, following } = this;
      if (history?.draft !== draft || history.remote !== remote) return;
      history.rows = rows;
      if (following?.draft === draft) this.paint(following);
    });
    this.history = { remote, draft, stop };
  }

  private stopHistory() {
    this.history?.stop();
    this.history = undefined;
  }

  // A run comes from the home, so it needs more than the same text.
  private async openRun(shown: Following, id: unknown) {
    if (!this.isCurrent(shown)) {
      void this.update(true);
      return;
    }
    const run = this.history?.rows?.find((row) => row.id === id);
    const { remote, draft, doc } = shown;
    if (!run || !remote || !draft || this.host.lookup(doc.uri) !== draft)
      return;
    try {
      await this.host.open(remote, run.match);
    } catch {
      if (this.isCurrent(shown))
        void window.showErrorMessage(
          t(
            "This run is no longer available. Refresh the document outline to see retained runs.",
          ),
        );
    }
  }
}
