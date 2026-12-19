import {
  commands,
  languages,
  Range,
  window,
  workspace,
  type ExtensionContext,
  type TextDocument,
} from "vscode";
import type { Remote } from "../../connection/session.ts";
import {
  yamlSelector,
  type CompletionSource,
  type ResolveSource,
} from "../completion/source.ts";
import { outlineStates } from "./states.ts";
import { covers, readContent, type Place } from "./content.ts";
import { indexNodes, outlineNodes } from "./nodes.ts";
import { createOutlineView, revealCommand, type Model } from "./view.ts";

// Typing and moving the cursor settle before the YAML is read again.
const settle = 300;

const noDocument = "Open a managed document or a linked configuration file.";
const nothingFound = "No triggers, entities or dependencies found yet.";
const noStates = "Entity states are not available.";

// A document, and where the cursor was when its outline was asked for.
// A linked file resolves to the automation or script at that offset.
type Target = { doc: TextDocument; offset: number };

// The outline on screen, with what it takes to tell when it went stale.
type Following = Target & {
  key: string;
  version: number;
  title?: string;
  source: CompletionSource;
  model: Model;
  places: ReadonlyMap<string, Place>;
  remote?: Remote;
  ids: string[];
};

function fileName(doc: TextDocument) {
  return decodeURIComponent(doc.uri.path.split("/").pop() ?? "");
}

// Follow the active managed or linked document in a view of its own.
// The returned function rereads everything after the home changed.
export function registerOutline(
  context: ExtensionContext,
  resolve: ResolveSource,
  current: () => Remote | undefined,
) {
  const view = createOutlineView();
  let following: Following | undefined;
  let pinned: Target | undefined;
  let generation = 0;
  let settling: ReturnType<typeof setTimeout> | undefined;
  const active = () =>
    view.visible && window.state.focused ? current() : undefined;
  const monitor = outlineStates(active, (source, states) => {
    if (following?.source === source && following.remote === active()) {
      view.tree.message = states ? undefined : noStates;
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
      ? [following.title, fileName(following.doc), pinned && "Pinned"]
          .filter(Boolean)
          .join(" · ")
      : undefined;
  }

  function clear() {
    following = undefined;
    monitor.stop();
    view.show(undefined, undefined, noDocument);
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
      return;
    }
    clear();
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
    const target = pinned ?? activeTarget();
    if (!target) return unavailable();

    const remote = current();
    const source = await resolveSafely(target);
    if (run !== generation || current() !== remote) return;
    if (!source) return unavailable(target);
    // The document moved on while it was resolved. Its next read follows.
    if (!source.current()) return;

    const { doc } = target;
    const key = [doc.uri, doc.version, source.start, source.kind, remote?.home]
      .map(String)
      .join("|");
    if (!force && following?.key === key && following.source.current()) return;

    // Read in one go while the source is current, so lines match the offsets.
    const content = readContent(source);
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
      model: { generation: run, nodes },
      places,
      ids: entities,
      remote,
    };
    view.show(
      following.model,
      monitor.states,
      !nodes.length
        ? nothingFound
        : entities.length && !monitor.states && !monitor.pending
          ? noStates
          : undefined,
    );
    describe();
  }

  function visibility() {
    if (view.visible && window.state.focused) void update(true);
    else {
      ++generation;
      monitor.stop();
    }
  }

  function later() {
    clearTimeout(settling);
    settling = setTimeout(() => void update(), settle);
  }

  function setPinned(target?: Target) {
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
    if (!following || following.doc.isClosed) {
      void window.showInformationMessage(
        "Open a managed document or a linked configuration file to pin its outline.",
      );
      return;
    }
    setPinned({ doc: following.doc, offset: following.offset });
  }

  function unpin() {
    if (!pinned) return;
    setPinned(undefined);
    void update(true);
  }

  async function reveal(expected: unknown, id: unknown) {
    const shown = following;
    if (!shown || expected !== shown.model.generation) return;
    const place = typeof id === "string" ? shown.places.get(id) : undefined;
    if (!place) return;

    // Offsets belong to the text they were read from. Never guess after an edit.
    const { doc } = shown;
    if (doc.isClosed || doc.version !== shown.version) {
      void update(true);
      return;
    }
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
      void window.showErrorMessage("Could not open " + fileName(doc) + ".");
    }
  }

  setPinned(undefined);
  context.subscriptions.push(
    view.tree,
    view.changes,
    view.tree.onDidChangeVisibility(visibility),
    window.onDidChangeWindowState(visibility),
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
      )
        return;
      later();
    }),
    workspace.onDidChangeTextDocument(({ document, contentChanges }) => {
      const open = pinned?.doc ?? window.activeTextEditor?.document;
      if (document === open && contentChanges.length) later();
    }),
    workspace.onDidCloseTextDocument((doc) => {
      if (pinned?.doc === doc) unpin();
      else if (following?.doc === doc) void update();
    }),
    commands.registerCommand("spook.pinOutline", pin),
    commands.registerCommand("spook.unpinOutline", unpin),
    commands.registerCommand(revealCommand, reveal),
    {
      dispose() {
        generation++;
        clearTimeout(settling);
        monitor.stop();
        following = undefined;
        pinned = undefined;
      },
    },
  );

  return () => {
    const remote = current();
    if (following?.remote !== remote) clear();
    else if (!remote?.client?.subscribe) monitor.stop();
    else if (following && following.version !== following.doc.version)
      return later();
    void update(true);
  };
}
