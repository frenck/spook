import {
  commands,
  type ExtensionContext,
  type TextDocument,
  type TextEditor,
  window,
  workspace,
} from "vscode";

import type { Remote } from "../../connection/session.ts";
import { setContext } from "../../context-key.ts";
import { t } from "../../i18n.ts";
import type { Section } from "../configuration/sections.ts";
import { configurationYaml } from "../configuration/sections.ts";
import { linkedSection } from "./linked-section.ts";

type Source = { sections: Section[]; current(): boolean };
type Projection = NonNullable<ReturnType<typeof linkedSection>>;

// resolve() verifies that the folder is linked to or mounted from the
// current home. Only the section under the cursor can be subscribed.
export function registerLinkedLive(
  context: ExtensionContext,
  current: () => Remote | undefined,
  resolve: (doc: TextDocument) => Promise<Source | undefined>,
  show: (doc: TextDocument, section: Projection) => void,
  clear: (doc: TextDocument) => void,
) {
  let session:
    { doc: TextDocument; remote: Remote; editor: TextEditor } | undefined;
  let active:
    { start: number; end: number; version: number; source: Source } | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let generation = 0;
  // Its marks stayed when the connection dropped, and wait for it to return.
  let waiting: TextDocument | undefined;
  const paused = new WeakSet<TextDocument>();
  const enabled = () =>
    workspace.isTrusted &&
    workspace.getConfiguration("spook.live").get("feedback") !== "off";
  const offset = (editor: TextEditor) =>
    editor.document.offsetAt(editor.selection.active);

  // Marks that wait for the connection can be next to a panel with the focus,
  // with no editor active at all.
  const front = () =>
    window.activeTextEditor ??
    window.visibleTextEditors.find(({ document }) => document === waiting);

  function release() {
    if (active && session) clear(session.doc);
    active = undefined;
  }

  function giveUp() {
    if (waiting) clear(waiting);
    waiting = undefined;
  }

  function stop() {
    ++generation;
    clearTimeout(timer);
    giveUp();
    if (!session) return;
    release();
    session = undefined;
    void setContext("spook.fileChecks", false);
  }

  // The connection dropped. That is no reason to take away what was known.
  function lose() {
    ++generation;
    clearTimeout(timer);
    if (active && session) waiting = session.doc;
    active = undefined;
    session = undefined;
    void setContext("spook.fileChecks", false);
  }

  function display(doc: TextDocument, source: Source, section: Projection) {
    active = {
      start: section.start,
      end: section.start + section.text.length,
      version: doc.version,
      source,
    };
    show(doc, section);
  }

  async function start(automatic = false) {
    const editor = front();
    const remote = current();
    if (!editor || !remote || !enabled() || session) return;
    const doc = editor.document;
    if (automatic && paused.has(doc)) return;
    const version = doc.version;
    const request = ++generation;
    const valid = () =>
      request === generation &&
      enabled() &&
      current() === remote &&
      front() === editor &&
      !doc.isClosed &&
      version === doc.version;
    const source = await resolve(doc);
    if (!valid()) return;
    const section =
      source?.current() && linkedSection(doc, source.sections, offset(editor));
    if (!source || !section) {
      giveUp();
      if (!automatic)
        void window.showInformationMessage(
          t(
            "Place the cursor inside a linked YAML automation or script with no blueprint, tags or aliases.",
          ),
        );
      return;
    }
    paused.delete(doc);
    if (waiting !== doc) giveUp();
    waiting = undefined;
    session = { doc, remote, editor };
    void setContext("spook.fileChecks", true);
    display(doc, source, section);
  }

  async function read(request: number) {
    if (!session || request !== generation) return;
    const { doc, remote, editor } = session;
    const version = doc.version;
    const source = await resolve(doc);
    if (request !== generation) return;
    if (!enabled() || doc.isClosed || current() !== remote || !source)
      return stop();
    // Whatever changed also asks for the next look.
    if (doc.version !== version || !source.current()) return;
    const section = linkedSection(doc, source.sections, offset(editor));
    if (section) display(doc, source, section);
    // One unfinished line does not undo what is known about the others.
    else if (!configurationYaml(doc).errors.length) release();
  }

  function autoStart() {
    const editor = front();
    if (
      session ||
      !editor ||
      editor.document.uri.scheme === "spook" ||
      !/\.ya?ml$/i.test(editor.document.uri.path) ||
      paused.has(editor.document) ||
      !current() ||
      !enabled()
    )
      return;
    ++generation;
    clearTimeout(timer);
    // The person typing did not ask for this one, so it fails without a word.
    timer = setTimeout(() => void start(true).catch(() => {}), 250);
  }

  function refresh() {
    if (!session) return autoStart();
    if (!enabled() || current() !== session.remote) return stop();
    const request = ++generation;
    clearTimeout(timer);
    timer = setTimeout(
      () =>
        void read(request).catch(() => {
          if (request === generation) stop();
        }),
      250,
    );
  }

  function follow(editor?: TextEditor) {
    if (!editor) return;
    if (waiting && waiting !== editor.document) giveUp();
    if (session && session.doc !== editor.document) stop();
    if (!session) return autoStart();
    session.editor = editor;
    if (active && active.version === session.doc.version) {
      const position = offset(editor);
      if (position < active.start || position > active.end) release();
      else if (active.source.current()) return;
    }
    refresh();
  }

  context.subscriptions.push(
    commands.registerCommand("spook.startFileChecks", () => start()),
    commands.registerCommand("spook.stopFileChecks", () => {
      if (session) paused.add(session.doc);
      stop();
    }),
    window.onDidChangeActiveTextEditor(follow),
    window.onDidChangeTextEditorSelection(({ textEditor }) => {
      if (textEditor === window.activeTextEditor) follow(textEditor);
    }),
    window.onDidChangeVisibleTextEditors((editors) => {
      if (!session) return;
      const visible = editors.find(
        (editor) => editor.document === session?.doc,
      );
      if (!visible) stop();
      else if (!editors.includes(session.editor)) follow(visible);
    }),
    workspace.onDidCloseTextDocument((doc) => {
      if (session?.doc === doc) stop();
      if (waiting === doc) waiting = undefined;
    }),
    { dispose: stop },
  );
  return { stop, lose, refresh, autoStart };
}
