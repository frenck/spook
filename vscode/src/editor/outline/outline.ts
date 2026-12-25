import {
  commands,
  type ExtensionContext,
  languages,
  Range,
  type TextDocument,
  type TextDocumentContentChangeEvent,
  type Uri,
  window,
  workspace,
} from "vscode";

import type { Away } from "../../connection/away.ts";
import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import { managedInputEntities } from "../blueprints/entity-inputs.ts";
import {
  type CompletionSource,
  type ResolveSource,
  yamlSelector,
} from "../completion/source.ts";
import { instance } from "../configuration/blueprints/inputs.ts";
import type { Draft } from "../drafts/draft.ts";
import type { RunMatch } from "../runs/run-matches.ts";
import { covers, outlineDocument, type Place, readContent } from "./content.ts";
import { indexNodes, type Node, outlineNodes } from "./nodes.ts";
import { problemGroup } from "./problems.ts";
import { type RecentRun, watchRuns } from "./recent-runs.ts";
import { resolvedTargets } from "./resolved-targets.ts";
import { outlineStates } from "./states.ts";
import { createOutlineView, revealCommand } from "./view.ts";

// Typing and moving the cursor settle before the YAML is read again.
const settle = 300;

const noDocument = t("Open an item from Home or a linked configuration file.");
const nothingFound = t("No triggers, entities or dependencies found yet.");
const noStates = t("Entity states are not available.");

// A document, and where the cursor was when its outline was asked for.
// A linked file resolves to the automation or script at that offset.
type Target = { doc: TextDocument; offset: number };
type Pin = Target & {
  section?: { kind: "automation" | "script"; end: number };
};

// Linked files can have many siblings. Track both ends so a replacement or
// split cannot silently transfer the pin to a different automation or script.
function movePin(pin: Pin, changes: readonly TextDocumentContentChangeEvent[]) {
  if (!pin.section) return pin;
  let start = pin.offset;
  let end = pin.section.end;
  // All ranges refer to the document before this batch of edits.
  for (const change of [...changes].sort(
    (a, b) => b.rangeOffset - a.rangeOffset,
  )) {
    const from = change.rangeOffset;
    const to = from + change.rangeLength;
    const delta = change.text.length - change.rangeLength;
    if (to <= start) {
      start += delta;
      end += delta;
    } else if (from < end) {
      if (from < start || to > end || (from === start && to === end)) return;
      end += delta;
    }
  }
  return { doc: pin.doc, offset: start, section: { ...pin.section, end } };
}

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
  places: ReadonlyMap<string, Place>;
  remote?: Remote;
  ids: string[];
};

function fileName(doc: TextDocument) {
  // VS Code already decoded the path, so a percent in it is part of the name.
  return doc.uri.path.split("/").pop() ?? "";
}

// Follow the active managed or linked document in a view of its own.
// The returned function rereads everything after the home changed.
export function registerOutline(
  context: ExtensionContext,
  resolve: ResolveSource,
  current: () => Remote | undefined,
  managed?: {
    lookup: (uri: Uri) => Draft | undefined;
    open: (remote: Remote, match: RunMatch) => Promise<void>;
  },
) {
  const view = createOutlineView();
  let following: Following | undefined;
  let pinned: Pin | undefined;
  let generation = 0;
  let history:
    | { draft: Draft; remote: Remote; rows?: RecentRun[]; stop: () => void }
    | undefined;
  function stopHistory() {
    history?.stop();
    history = undefined;
  }
  let settling: ReturnType<typeof setTimeout> | undefined;
  const active = () =>
    view.visible && window.state.focused ? current() : undefined;
  const monitor = outlineStates(active, (source, states) => {
    if (following?.source === source && following.remote === active()) {
      view.tree.message = states ? undefined : t(noStates);
      view.update(states);
    }
  });

  function followable(doc: TextDocument) {
    return languages.match(yamlSelector, doc) > 0;
  }

  function activeTarget(): Target | undefined {
    const editor = window.activeTextEditor;
    if (!editor || !followable(editor.document)) return;
    return {
      doc: editor.document,
      offset: editor.document.offsetAt(editor.selection.active),
    };
  }

  function describe() {
    view.tree.description = following
      ? [following.title, fileName(following.doc), pinned && t("Pinned")]
          .filter(Boolean)
          .join(" · ")
      : undefined;
  }

  function currentView(shown: Following) {
    return (
      following === shown &&
      view.visible &&
      window.state.focused &&
      current() === shown.remote &&
      shown.source.current() &&
      !shown.doc.isClosed
    );
  }

  function paint(shown: Following) {
    if (!currentView(shown)) return;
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
    view.show(
      { key: shown.key, nodes },
      monitor.states,
      !nodes.length
        ? t(nothingFound)
        : shown.ids.length && !monitor.states && !monitor.pending
          ? t(noStates)
          : undefined,
    );
  }

  function problems(shown: Following, diagnosticsOnly = false) {
    if (!currentView(shown)) return;
    const next = problemGroup(
      shown.doc,
      shown.source,
      languages.getDiagnostics(shown.doc.uri),
    );
    // Other extensions and other sections of this file also fire diagnostics.
    // Compare just the bounded Problems group before rebuilding the whole tree.
    if (
      diagnosticsOnly &&
      JSON.stringify(next) === JSON.stringify(shown.problems)
    )
      return;
    shown.problems = next;
    paint(shown);
  }

  function details(
    shown: Following,
    parsed?: ReturnType<typeof outlineDocument>,
  ) {
    const { remote, draft, source } = shown;
    if (history && (history.remote !== remote || history.draft !== draft))
      stopHistory();
    if (
      !draft ||
      !remote ||
      !source.data ||
      draft.home !== remote.home ||
      draft.kind === "dashboard"
    )
      return;
    if (!history && !draft.isNew) {
      const stop = watchRuns(remote, draft, (rows) => {
        if (history?.draft !== draft || history.remote !== remote) return;
        history.rows = rows;
        if (following?.draft === draft) paint(following);
      });
      history = { remote, draft, stop };
    }
    void resolvedTargets(remote, source, () => !currentView(shown), parsed?.doc)
      .then((targets) => {
        if (!targets || !currentView(shown)) return;
        shown.targets = targets;
        shown.ids = indexNodes([...shown.nodes, targets]).entities;
        void monitor.follow(source, shown.ids);
        paint(shown);
      })
      .catch(() => undefined);
  }

  function clear() {
    stopHistory();
    following = undefined;
    monitor.stop();
    view.show(undefined, undefined, t(noDocument));
    describe();
  }

  // A log, a web view or a Python file has no outline to offer. The last
  // document keeps its outline until it is closed, or replaced by another.
  function unavailable(target?: Target) {
    const previous = following;
    if (
      !pinned &&
      previous &&
      previous.remote === current() &&
      !previous.doc.isClosed &&
      previous.doc !== target?.doc &&
      previous.source.current()
    ) {
      void monitor.follow(previous.source, previous.ids);
      if (!history && previous.draft) details(previous);
      problems(previous);
      return;
    }
    clear();
  }

  // The home dropped or is back while something else is active. The document
  // on screen has to be read again, now without or with the home.
  function otherConnection(): Target | undefined {
    if (following && following.remote !== current() && !following.doc.isClosed)
      return following;
  }

  async function resolveSafely({ doc, offset }: Target) {
    try {
      return await resolve(doc, offset);
    } catch {
      return;
    }
  }

  async function update(force = false) {
    const run = ++generation;
    // A hidden view reads nothing. Showing it brings it up to date.
    if (!view.visible || !window.state.focused) return;
    const target = pinned ?? activeTarget() ?? otherConnection();
    if (!target) return unavailable();

    const remote = current();
    const source = await resolveSafely(target);
    if (run !== generation || current() !== remote) return;
    // The document moved on while it was resolved. Its next read follows.
    if (source && !source.current()) return;
    if (pinned?.section) {
      if (
        !source ||
        source.kind !== pinned.section.kind ||
        source.start !== pinned.offset ||
        !covers(source, pinned.section.end)
      )
        return unpin();
      pinned.section.end = source.start + source.text.trimEnd().length;
    }
    if (!source) return unavailable(target);

    const { doc } = target;
    const key = [doc.uri, doc.version, source.start, source.kind, remote?.home]
      .map(String)
      .join("|");
    if (!force && following?.key === key && following.source.current()) {
      void monitor.follow(following.source, following.ids);
      return;
    }

    // Read in one go while the source is current, so lines match the offsets.
    const parsed = outlineDocument(source);
    const content = readContent(source, parsed);
    if (
      remote &&
      doc.uri.scheme === "spook" &&
      (source.kind === "automation" || source.kind === "script") &&
      source.data?.blueprints &&
      content.blueprint?.inputs.length &&
      content.uses
    ) {
      const path = content.blueprint.path;
      const installed = await source.data
        .blueprints(source.kind)
        .catch(() => []);
      if (run !== generation || current() !== remote || !source.current())
        return;
      // Only a unique installed definition can distinguish an entity input
      // from ordinary text that happens to look like an entity ID.
      const matches = installed.filter((item) => item.path === path);
      if (matches.length === 1) {
        const use = instance(source.text);
        if (use) {
          content.uses.push(
            ...managedInputEntities(source.text, use, matches[0]),
          );
          content.uses.sort((a, b) => a.start - b.start);
        }
      }
    }
    const nodes = outlineNodes(
      content,
      (offset) => doc.positionAt(offset).line + 1,
    );
    const { places, entities } = indexNodes(nodes);
    await monitor.follow(source, entities);
    if (run !== generation || current() !== remote || !source.current()) return;

    following = {
      ...target,
      key,
      version: doc.version,
      title: content.title,
      source,
      nodes,
      draft: managed?.lookup(doc.uri),
      places,
      ids: entities,
      remote,
    };
    details(following, parsed);
    problems(following);
    describe();
  }

  function visibility() {
    if (view.visible && window.state.focused) void update(true);
    else {
      ++generation;
      stopHistory();
      monitor.stop();
    }
  }

  function later() {
    clearTimeout(settling);
    settling = setTimeout(() => void update(), settle);
  }

  function setPinned(target?: Pin) {
    pinned = target;
    void commands.executeCommand(
      "setContext",
      "spook.outlinePinned",
      target !== undefined,
    );
    describe();
  }

  function pin() {
    if (pinned) return;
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
    setPinned(
      source.documentEntities && (kind === "automation" || kind === "script")
        ? {
            doc,
            offset: start,
            section: { kind, end: start + source.text.trimEnd().length },
          }
        : { doc, offset },
    );
    void update();
  }

  function unpin() {
    if (!pinned) return;
    setPinned(undefined);
    void update(true);
  }

  async function reveal(key: unknown, id: unknown, start?: unknown) {
    const shown = following;
    // The outline is also drawn again when states, problems or runs arrive.
    // A row from just before that still works, as long as the text is the same.
    if (!shown || key !== shown.key) return;
    const place = typeof id === "string" ? shown.places.get(id) : undefined;

    // Offsets belong to the text they were read from. Never guess after an edit.
    const { doc } = shown;
    if (doc.isClosed || doc.version !== shown.version) {
      void update(true);
      return;
    }
    if (!place) {
      // A run comes from the home, so it needs more than the same text.
      if (!currentView(shown)) {
        void update(true);
        return;
      }
      const run = history?.rows?.find((row) => row.id === id);
      if (
        !run ||
        !managed ||
        !shown.remote ||
        !shown.draft ||
        managed.lookup(doc.uri) !== shown.draft
      )
        return;
      try {
        await managed.open(shown.remote, run.match);
      } catch {
        if (currentView(shown))
          void window.showErrorMessage(
            t(
              "This run is no longer available. Refresh the document outline to see retained runs.",
            ),
          );
      }
      return;
    }
    // An ID can move on to another place, like the second use of an entity.
    if (place.start !== start) return;
    try {
      await window.showTextDocument(doc, {
        selection: new Range(
          doc.positionAt(place.start),
          doc.positionAt(place.end),
        ),
        viewColumn: window.visibleTextEditors.find(
          (editor) => editor.document === doc,
        )?.viewColumn,
        preview: false,
      });
    } catch {
      void window.showErrorMessage(t("Could not open {0}.", fileName(doc)));
    }
  }

  setPinned(undefined);
  context.subscriptions.push(
    view.tree,
    view.changes,
    view.tree.onDidChangeVisibility(visibility),
    window.onDidChangeWindowState(visibility),
    languages.onDidChangeDiagnostics(({ uris }) => {
      const shown = following;
      if (
        shown &&
        uris.some((uri) => uri.toString() === shown.doc.uri.toString())
      )
        problems(shown, true);
    }),
    window.onDidChangeActiveTextEditor(() => {
      if (!pinned) void update();
    }),
    // A linked file holds many automations. Moving within the one on screen
    // needs no new reading.
    window.onDidChangeTextEditorSelection(({ textEditor, selections }) => {
      if (pinned || textEditor !== window.activeTextEditor) return;
      const { document } = textEditor;
      const offset = document.offsetAt(selections[0].active);
      if (
        following?.doc === document &&
        following.version === document.version &&
        covers(following.source, offset)
      ) {
        // A slower request for another section must not take over.
        ++generation;
        clearTimeout(settling);
        if (view.visible && window.state.focused)
          void monitor.follow(following.source, following.ids);
        return;
      }
      later();
    }),
    workspace.onDidChangeTextDocument(({ document, contentChanges }) => {
      const open = pinned?.doc ?? window.activeTextEditor?.document;
      if (document !== open || !contentChanges.length) return;
      if (pinned?.section) {
        ++generation;
        const moved = movePin(pinned, contentChanges);
        if (!moved) return unpin();
        pinned = moved;
      }
      later();
    }),
    workspace.onDidCloseTextDocument((doc) => {
      if (pinned?.doc === doc) unpin();
      else if (following?.doc === doc) void update();
    }),
    commands.registerCommand("spook.refreshOutline", () => {
      stopHistory();
      return update(true);
    }),
    commands.registerCommand("spook.pinOutline", pin),
    commands.registerCommand("spook.unpinOutline", unpin),
    commands.registerCommand(revealCommand, reveal),
    {
      dispose() {
        generation++;
        stopHistory();
        clearTimeout(settling);
        monitor.stop();
        following = undefined;
        pinned = undefined;
      },
    },
  );

  let known = current()?.home;
  return (away?: Away) => {
    const remote = current();
    const home = remote?.home ?? away?.home;
    // A home that is away, or back, does not change what the document says.
    const stays = known === home;
    known = home;
    if (!stays) clear();
    else if (following && following.remote !== remote) stopHistory();
    else if (!remote?.client?.subscribe) monitor.stop();
    else if (following && following.version !== following.doc.version)
      return later();
    // Configuration changes also arrive here on each local YAML edit. A
    // pinned managed draft and its live subscriptions don't depend on them.
    else if (
      pinned?.doc.uri.scheme === "spook" &&
      following?.doc === pinned.doc &&
      currentView(following)
    )
      return;
    void update(true);
  };
}
